"""Pipelined MPS deformation + Core ML decoder for Ampixa portrait models."""

from pathlib import Path
import multiprocessing as mp
import os, sys
import numpy as np

root = Path(__file__).resolve().parents[2]
cache = root / ".fewzen-avatar"
lab = cache / "lab"
weights = cache / "speech-model"
sys.path[:0] = [str(cache / "ampixa"), str(root / "fewzen/avatar")]
os.environ["AMPIXA_TH_WEIGHTS"] = str(weights)
from ampixa_talkinghead import renderers

BATCH = 4


def views(pair):
    return (
        np.frombuffer(pair[0], np.float32).reshape(BATCH, 256, 64, 64),
        np.frombuffer(pair[1], np.uint8).reshape(BATCH, 512, 512, 3),
    )


def decode_worker(conn, slots):
    # Core ML holds Python's GIL during prediction. Keep it off the MPS process.
    try:
        dec = renderers._CoreMLModel(weights / "coreml/decoder.mlpackage", "CPU_AND_NE")
        with np.load(weights / "coreml/decoder_ref.npz") as test:
            x = (
                np.random.default_rng(int(test["seed"]))
                .standard_normal((1, 256, 64, 64))
                .astype(np.float32)
            )
            got = next(iter(dec.predict({"feat": x}).values()))
            psnr = -10 * np.log10(
                max(np.mean((got - test["img"].astype(np.float32)) ** 2), 1e-12)
            )
            if not psnr >= 40:
                raise RuntimeError(f"Decoder accuracy check failed ({psnr:.1f} dB)")
        conn.send(("ready", float(psnr)))
        while True:
            request = conn.recv()
            if request is None:
                break
            slot, count = request
            features, output = views(slots[slot])
            predictions = dec.predict(
                [dict(feat=features[k : k + 1]) for k in range(count)]
            )
            for k, pred in enumerate(predictions):
                rgb = next(iter(pred.values()))[0]
                output[k] = np.clip(rgb[::-1].transpose(1, 2, 0) * 255, 0, 255)
            conn.send(("done", slot))
    except (EOFError, BrokenPipeError):
        return
    except BaseException as exc:
        conn.send(("error", str(exc)))
    finally:
        conn.close()


class Pipeline:
    def __init__(self, split=True):
        self.split = split
        ctx = mp.get_context("spawn")
        self.slots = [
            (
                ctx.RawArray("f", BATCH * 256 * 64 * 64),
                ctx.RawArray("B", BATCH * 512 * 512 * 3),
            )
            for _ in range(2)
        ]
        self.conn, client = ctx.Pipe()
        self.child = ctx.Process(
            target=decode_worker, args=(client, self.slots), daemon=True
        )
        self.child.start()
        client.close()
        try:
            import torch
            import metal

            torch.set_num_threads(4)
            model = torch.load(
                weights / "realtime/renderer.pt", map_location="cpu", weights_only=True
            )
            warp = renderers.build_warp(model["warp_args"])
            warp.load_state_dict(model["warp"])
            self.warp = warp.eval().to("mps")
            self.dec = renderers.build_decoder(model["dec_args"])
            self.dec.load_state_dict(model["dec"])
            self.dec.eval().to("mps")
            metal.configure(self.warp, self.dec)
            self.warp = metal.paired_warp(self.warp)
            self.psnr = self.receive("ready")
        except BaseException:
            self.close()
            raise

    def receive(self, expected):
        if not self.conn.poll(45):
            raise TimeoutError("No response from Core ML")
        event, value = self.conn.recv()
        if event != expected:
            raise RuntimeError(f"Decoder {event}: {value}")
        return value

    def close(self):
        try:
            self.conn.send(None)
        except (BrokenPipeError, EOFError, OSError):
            pass
        self.child.join(3)
        if self.child.is_alive():
            self.child.terminate()
            self.child.join()
        self.conn.close()

    def frames(self, volume, source, poses, eyes, cancel=lambda: False):
        """Yield borrowed frames. The next batch may overwrite the last one.

        Core ML decodes three frames in a separate process while Metal decodes
        the fourth and prepares the next batch. Drain the outstanding response
        on cancellation to keep the pipe aligned for the next utterance.
        """
        import torch

        def crop(slot, count):
            if self.receive("done") != slot:
                raise RuntimeError("Frames out of order")
            return views(self.slots[slot])[1][:count]

        with torch.inference_mode():
            f = torch.as_tensor(volume, dtype=torch.half, device="mps")
            s = torch.as_tensor(source, dtype=torch.half, device="mps")
            d = torch.as_tensor(poses, dtype=torch.half, device="mps")
            lids = torch.as_tensor(eyes, dtype=torch.half, device="mps")
            pending = None
            for batch, i in enumerate(range(0, len(d), BATCH)):
                if cancel():
                    break
                slot = batch % 2
                driving = d[i : i + BATCH]
                n = len(driving)
                if n < BATCH:
                    driving = torch.cat(
                        [driving, driving[-1:].expand(BATCH - n, -1, -1)]
                    )
                # Interpolate neural appearance volumes at three eyelid positions.
                blend = lids[i : i + BATCH]
                if n < BATCH:
                    blend = torch.cat([blend, blend[-1:].expand(BATCH - n, -1)])
                features = (blend @ f.view(3, -1)).view(BATCH, 32, 16, 64, 64)
                latent = self.warp(features, s.expand(BATCH, -1, -1), driving)
                features, _ = views(self.slots[slot])
                features[:n] = latent[:n].float().cpu().numpy()
                extra = self.split and n == BATCH
                self.conn.send((slot, n - int(extra)))
                if extra:
                    # Submit the GPU work before consuming the preceding batch.
                    # Defer the CPU readback until those frames have been sent.
                    img = (self.dec(latent[-1:])[0].permute(1, 2, 0) * 255).byte()
                if pending:
                    yield from crop(*pending)
                if extra:
                    views(self.slots[slot])[1][n - 1] = img.cpu().numpy()[:, :, ::-1]
                pending = (slot, n)
            if pending:
                yield from crop(*pending)


class Detail:
    """Full LivePortrait warp and decoder on each pose. Offline only."""

    def __init__(self):
        import metal, render as lp

        self.warp = lp.model("warping_module", lp.WarpingNetwork)
        decode = lp.model("spade_generator", lp.SPADEDecoder)
        self.eye = lp.model("eye", lp.StitchingRetargetingNetwork, "eye")
        self.generate = metal.configure(self.warp, decode)

    def frames(self, volume, source, poses, eyes):
        import torch

        with torch.inference_mode():
            f = torch.as_tensor(volume[:1], device="mps", dtype=torch.float16)
            s = torch.as_tensor(source, device="mps")
            closed = self.eye(
                torch.cat([s.flatten(1), s.new_tensor([[0.32, 0.32, 0]])], 1)
            ).view_as(s)
            for pose, weights in zip(poses, eyes):
                d = s.new_tensor(pose[None]) + closed * float(
                    0.55 * weights[1] + weights[2]
                )
                img = self.generate(f, d, s)[0].permute(1, 2, 0)
                yield (img * 255).byte().cpu().numpy()[:, :, ::-1]

    def close(self):
        pass
