"""Offline speech-driven comparison using Ditto motion and our local LivePortrait renderer."""

import argparse
from concurrent.futures import ThreadPoolExecutor
import subprocess
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "avatar"))
import render as lp
from widescreen import composite, sets
import cv2
import torch
import numpy as np
import onnxruntime as ort

repo = lp.cache / "ditto"
sys.path.insert(0, str(repo))
from core.atomic_components.audio2motion import Audio2Motion
from core.aux_models.hubert_stream import HubertStreaming

lab = lp.cache / "lab"


def motion_track(audio, info):
    np.random.seed(42)
    hubert = HubertStreaming(str(repo / "weights/hubert.onnx"), device="cpu")
    # Ditto uses 5 frames of speech per window with 3 left and 2 right context.
    n = (len(audio) + 639) // 640
    padded = np.pad(audio, (2000, 6480))
    features = np.concatenate(
        [
            hubert(padded[s : s + 6480])[-14:-4].reshape(5, 2, 1024).mean(1)
            for s in range(0, n * 640, 3200)
        ]
    )[:n]
    model = Audio2Motion(
        dict(
            model_path=str(repo / "weights/lmdm_v0.4_hubert.onnx"),
            device="cpu",
            audio_feat_dim=1103,
        )
    )
    source = {k: v.cpu().numpy() for k, v in info.items()}
    model.setup(source, sampling_timesteps=25)
    neutral = np.full(8, 0.0003347, np.float32)
    neutral[4] = 1 - 7 * neutral[0]
    controls = np.r_[
        neutral,
        np.array([0.32, 0.32, 0, 0, 0, 0, 0, 0], np.float32),
        source["kp"].flatten(),
    ]
    cond = np.column_stack([features, np.tile(controls, (n, 1))])
    seq = None
    for start in range(0, n, model.valid_clip_len):
        window = cond[start : start + 80]
        seq = model(
            np.pad(window, ((0, 80 - len(window)), (0, 0)), mode="edge")[None], seq
        )
        if seq.shape[1] >= n:
            break
    return model.cvt_fmt(seq[:, :n])


@torch.inference_mode()
def run(name, wav, engine="metal", expressive=False):
    t = time.monotonic()
    audio = np.frombuffer(
        subprocess.check_output(
            [
                "ffmpeg",
                "-v",
                "error",
                "-i",
                str(wav),
                "-ac",
                "1",
                "-ar",
                "16000",
                "-f",
                "f32le",
                "-",
            ]
        ),
        dtype="<f4",
    )
    i = [s[0] for s in sets].index(name)
    _, file, top = sets[i]
    photo = cv2.imread(str(lp.root / file))
    crop = cv2.resize(photo[top : top + 1122], (256, 256))
    x = (
        torch.tensor(crop[:, :, ::-1].copy(), device=lp.device)
        .permute(2, 0, 1)[None]
        .float()
        / 255
    )
    info = lp.model("motion_extractor", lp.MotionExtractor)(x)
    track = motion_track(audio, info)
    print(len(track), "frames, motion seconds", time.monotonic() - t, flush=True)
    features = lp.model("appearance_feature_extractor", lp.AppearanceFeatureExtractor)(
        x
    )
    warp = lp.model("warping_module", lp.WarpingNetwork)
    decode = lp.model("spade_generator", lp.SPADEDecoder)
    if engine in ("metal", "cached") and lp.device == "mps":
        from metal import configure, cached

        generate = (cached if engine == "cached" else configure)(warp, decode)
        features = features.half()
    else:
        engine = "reference"

        def generate(f, d, s):
            return decode(warp(f, d, s)["out"])

    stitch = lp.model("eye", lp.StitchingRetargetingNetwork, "stitching")
    eye = lp.model("eye", lp.StitchingRetargetingNetwork, "eye")
    rooms = cv2.imread(str(lp.root / "fewzen/avatar/rooms.png"))
    opts = ort.SessionOptions()
    opts.intra_op_num_threads = 5
    mat = ort.InferenceSession(
        str(lp.cache / "models/modnet.onnx"), opts, providers=["CPUExecutionProvider"]
    )
    wide = composite(mat, rooms[i * 384 + 3 : (i + 1) * 384 - 3], photo, top, name)

    def angles(d):
        return [
            lp.headpose_pred_to_degree(torch.as_tensor(d[k], device=lp.device))
            for k in ("pitch", "yaw", "roll")
        ]

    base = angles(info)
    initial = angles(track[0])

    def points(rot, exp):
        p = (info["kp"].view(1, 21, 3) @ lp.get_rotation_matrix(*rot) + exp) * info[
            "scale"
        ].view(1, 1, 1)
        p[:, :, :2] += info["t"][:, None, :2]
        return p

    exp = info["exp"].view(1, 21, 3)
    src = points(base, exp)
    blink = eye(
        torch.cat([src.flatten(1), x.new_tensor([[0.32, 0.32, 0]])], 1)
    ).view_as(src)
    # Ease back to the portrait's resting mouth during pauses. Look ahead
    # one frame so a plosive release can open before the sound peaks.
    blocks = np.pad(audio, (0, len(track) * 640 - len(audio))).reshape(-1, 640)
    rms = np.sqrt(np.mean(blocks**2, axis=1))
    floor = max(float(np.percentile(rms, 90)), 1e-6)
    activity = np.clip((rms / floor - 0.055) / 0.19, 0, 1)
    activity = np.convolve(np.pad(activity, (1, 1)), [0.26, 0.59, 0.15], mode="valid")
    target = lab / f"{name}-{wav.stem}-neural.mp4"
    if engine == "cached":
        target = lab / f"{name}-{wav.stem}-cached.mp4"
    if expressive:
        target = target.with_stem(target.stem + "-expressive")
        # Transfer changes relative to the initial expression, keeping the
        # portrait's brow position and gaze. Smooth only the upper face.
        driver = np.stack([d["exp"].reshape(21, 3) for d in track])
        smoothed = np.stack(
            [np.mean(driver[max(0, k - 2) : k + 3], axis=0) for k in range(len(driver))]
        )
        upper = x.new_tensor(smoothed - smoothed[:1]).clamp(-0.012, 0.012)
        # Preserve soft consonants. Only return fully to rest in a sustained gap.
        soft = np.clip((rms / floor - 0.012) / 0.11, 0, 1)
        soft = np.convolve(
            np.pad(soft, (2, 2)), [0.08, 0.22, 0.4, 0.22, 0.08], mode="valid"
        )
        activity = np.maximum(activity, soft * 0.86)
    tmp = target.with_suffix(".part.mp4")

    def background(frame):
        proc.stdin.write(wide(frame).tobytes())

    pending = None
    with (
        subprocess.Popen(
            [
                "ffmpeg",
                "-loglevel",
                "error",
                "-y",
                "-f",
                "rawvideo",
                "-pix_fmt",
                "bgr24",
                "-s",
                "1024x576",
                "-r",
                "25",
                "-i",
                "-",
                "-i",
                str(wav),
                "-c:v",
                "libx264",
                "-crf",
                "15",
                "-pix_fmt",
                "yuv420p",
                "-c:a",
                "aac",
                "-movflags",
                "+faststart",
                str(tmp),
            ],
            stdin=subprocess.PIPE,
        ) as proc,
        ThreadPoolExecutor(max_workers=1) as pool,
    ):
        for j, d in enumerate(track):
            rot = [
                a + (1.25 if expressive else 0.75) * (b - c)
                for a, b, c in zip(base, angles(d), initial)
            ]
            driving = x.new_tensor(d["exp"]).view_as(exp)
            expression = exp.clone()
            if expressive:
                expression += 0.72 * upper[j]
            lips = [6, 12, 14, 17, 19, 20]
            expression[:, lips] = torch.lerp(
                exp[:, lips], driving[:, lips], float(activity[j])
            )
            dest = points(rot, expression)
            corr = stitch(torch.cat([src.flatten(1), dest.flatten(1)], 1))
            dest += corr[:, :-2].view_as(src) + blink * np.exp(
                -((((j + 40) % 112 - 56) / 1.85) ** 2)
            )
            dest[:, :, :2] += corr[:, None, -2:]
            out = generate(features, dest, src).float()
            frame = (out[0].permute(1, 2, 0).cpu().numpy()[:, :, ::-1] * 255).astype(
                np.uint8
            )
            if pending is not None:
                pending.result()
            pending = pool.submit(background, frame)
            if j == 0:
                warm = time.monotonic()
                print(engine, "first frame", warm - t, flush=True)
        pending.result()
        print("warm fps", (len(track) - 1) / (time.monotonic() - warm), flush=True)
    if proc.returncode:
        raise RuntimeError("Encode failed")
    tmp.replace(target)
    print(target, "total seconds", time.monotonic() - t)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument(
        "name", nargs="?", default="business", choices=[s[0] for s in sets]
    )
    parser.add_argument(
        "wav", type=Path, nargs="?", default=lab / "samples/daniel-1.wav"
    )
    parser.add_argument(
        "--engine", choices=["metal", "reference", "cached"], default="metal"
    )
    parser.add_argument("--expressive", action="store_true")
    run(**vars(parser.parse_args()))
