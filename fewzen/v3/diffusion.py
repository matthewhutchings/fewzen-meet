"""Generate the entire portrait including shoulders, without a face patch."""

import argparse
import logging
import subprocess
import sys
import time
from contextlib import ExitStack
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "lab/flashhead"))
import render as model


def bounded_attention(original):
    """Keep full keys and values, slicing independent non-causal query rows on Metal."""
    import torch

    def attention(q, k, v, *args, **kwargs):
        if args or kwargs or q.device.type != "mps" or q.ndim != 4:
            return original(q, k, v, *args, **kwargs)
        # Bound the temporary score matrix, including its batch and head axes.
        rows = max(1, (64 * 1024**2) // (q.size(0) * q.size(1) * k.size(-2)))
        if q.size(-2) <= rows:
            return original(q, k, v)
        return torch.cat(
            [original(x.contiguous(), k, v) for x in q.split(rows, dim=-2)], dim=-2
        )

    return attention


def render(folder, wide_size=None):
    logging.basicConfig(level=logging.INFO, format="%(message)s")
    start = time.monotonic()
    model.check_weights()
    import torch

    with ExitStack() as stack:
        if wide_size:
            stack.enter_context(patch.multiple(model, BLOCK=33, STRIDE=33 - model.CONTEXT))
            fn = torch.nn.functional
            stack.enter_context(
                patch.object(
                    fn,
                    "scaled_dot_product_attention",
                    bounded_attention(fn.scaled_dot_product_attention),
                )
            )
        _run(folder, wide_size, start)


def _run(folder, wide_size, start):
    import torch

    audio, count, blocks = model.read_audio(folder / "narration.wav")
    size = wide_size or 384
    temp = folder / "diffusion.part.mp4"
    cmd = [
        "ffmpeg",
        "-v",
        "error",
        "-y",
        "-f",
        "rawvideo",
        "-pix_fmt",
        "rgb24",
        "-s",
        f"{size}x{size}",
        "-r",
        str(model.FPS),
        "-i",
        "-",
        "-i",
        str(folder / "narration.wav"),
        "-c:v",
        "libx264",
        "-crf",
        "14",
        "-pix_fmt",
        "yuv420p",
        "-c:a",
        "aac",
        "-b:a",
        "160k",
        str(temp),
    ]
    with torch.inference_mode():
        pipe = model.build_pipeline()
        pipe.prepare_params(
            cond_image_path_or_dir=str(
                folder / ("portrait.jpg" if wide_size else "reference.png")
            ),
            target_size=(size, size),
            frame_num=model.BLOCK,
            motion_frames_num=model.CONTEXT,
            sampling_steps=4,
            seed=9999 if wide_size else 42,
            color_correction_strength=0.8 if wide_size else 0.0,
            shift=5.0,
            use_face_crop=False,
        )
        torch.mps.synchronize()
        torch.mps.empty_cache()
        print(f"Prepared in {time.monotonic() - start:.1f}s", flush=True)
        written = 0
        with subprocess.Popen(cmd, stdin=subprocess.PIPE) as encoder:
            for i, block in enumerate(model.generate(pipe, audio, blocks, start)):
                if block.shape != (model.BLOCK, size, size, 3):
                    raise ValueError(f"Unexpected diffusion output {block.shape}")
                for frame in block[model.CONTEXT if i else 0 :]:
                    if written == count:
                        break
                    encoder.stdin.write(frame.tobytes())
                    written += 1
    if encoder.returncode or written != count:
        raise RuntimeError("Incomplete diffusion export")
    temp.replace(folder / "diffusion.mp4")
    print(f"elapsed {time.monotonic() - start:.3f}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("folder", type=Path)
    parser.add_argument("--wide-size", type=int, choices=(384, 512, 640))
    args = parser.parse_args()
    render(args.folder.resolve(), args.wide_size)
