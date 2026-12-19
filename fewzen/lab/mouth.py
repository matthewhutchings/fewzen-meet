"""Generate a speech-conditioned lower face over the moving 3D portrait, on MLX."""

import argparse
import subprocess
import sys
import time
from pathlib import Path

import cv2
import mlx.core as mx
import numpy as np

lab = Path(__file__).resolve().parents[2] / ".fewzen-avatar/lab"
sys.path.insert(0, str(lab.parent / "muse-mlx"))
from musetalk_mlx.pipeline_mlx import MuseTalkPipeline
from musetalk_mlx.whisper.log_mel import log_mel_spectrogram, N_SAMPLES
from musetalk_mlx.whisper.audio2feature import get_whisper_chunk

# Registered to the neutral face in the three 1024x576 compositions.
boxes = {
    "business": (431, 142, 596, 370, 299),
    "studio": (426, 140, 601, 381, 305),
    "relaxed": (427, 141, 600, 379, 302),
}


def features(pipe, wav):
    n = (len(wav) + 639) // 640
    wav = np.pad(wav, (0, n * 640 - len(wav)))
    seq = []
    for k in range(0, len(wav), N_SAMPLES):
        m = log_mel_spectrogram(mx.array(wav[k : k + N_SAMPLES]))
        seq.append(pipe.whisper_encoder(m.astype(mx.float16)))
    return get_whisper_chunk(mx.concatenate(seq, axis=1), len(wav) + 1).astype(
        mx.float16
    )


def encode(pipe, crops):
    # Encode both views as a single batch. Deterministic means reduce shimmer.
    x = (
        mx.array(np.stack(crops)[:, :, :, ::-1].copy(), mx.float16).transpose(
            0, 3, 1, 2
        )
        / 127.5
        - 1
    )
    masked = mx.where(mx.arange(256)[None, None, :, None] < 128, x, -1)
    mean = pipe.vae.encode(mx.concatenate([masked, x], axis=0)).mean
    return mx.concatenate(mx.split(mean, 2), axis=1) * pipe.scaling_factor


def render(pipe, name, path, src):
    t = time.perf_counter()
    samples = np.frombuffer(
        subprocess.check_output(
            [
                "ffmpeg",
                "-v",
                "error",
                "-i",
                str(path),
                "-vn",
                "-ar",
                "16000",
                "-ac",
                "1",
                "-f",
                "f32le",
                "-",
            ]
        ),
        "<f4",
    )
    audio = features(pipe, samples)
    count = len(audio)
    x, y, r, b, lip = boxes[name]
    yy, xx = np.mgrid[y:b, x:r]
    dist = ((xx - 512) / 60) ** 2 + ((yy - lip - 4) / 40) ** 2
    w = np.clip((1.18 - dist) / 0.66, 0, 1).astype("f")[:, :, None]
    w = w * w * (3 - 2 * w)
    target = src.with_name(src.stem + "-mouth.mp4")
    clip = cv2.VideoCapture(str(src))
    if (
        not clip.isOpened()
        or clip.get(cv2.CAP_PROP_FPS) != 25
        or int(clip.get(cv2.CAP_PROP_FRAME_COUNT)) != count
    ):
        raise ValueError(f"Expected {count} source frames at 25 fps from {src}")
    tmp = target.with_suffix(".part.mp4")
    with subprocess.Popen(
        [
            "ffmpeg",
            "-nostdin",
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
            str(path),
            "-map",
            "0:v",
            "-map",
            "1:a",
            "-c:v",
            "libx264",
            "-preset",
            "veryfast",
            "-crf",
            "13",
            "-pix_fmt",
            "yuv420p",
            "-c:a",
            "aac",
            "-b:a",
            "160k",
            "-movflags",
            "+faststart",
            str(tmp),
        ],
        stdin=subprocess.PIPE,
    ) as p:
        for k in range(0, count, 2):
            batch = audio[k : k + 2]
            frames = [clip.read()[1] for _ in range(len(batch))]
            crops = [
                cv2.resize(img[y:b, x:r], (256, 256), interpolation=cv2.INTER_CUBIC)
                for img in frames
            ]
            latent = encode(pipe, crops)
            mx.eval(latent)
            out = pipe.generate_faces(latent, batch)
            for img, face in zip(frames, out):
                patch = cv2.resize(
                    face, (r - x, b - y), interpolation=cv2.INTER_LANCZOS4
                )
                img[y:b, x:r] = w * patch + (1 - w) * img[y:b, x:r]
                p.stdin.write(img.tobytes())
            if k % 20 == 0:
                print(
                    k,
                    count,
                    round(mx.get_peak_memory() / 1e9, 2),
                    round(time.perf_counter() - t, 2),
                    flush=True,
                )
    clip.release()
    if p.returncode:
        raise RuntimeError("Encoding failed")
    tmp.replace(target)
    elapsed = time.perf_counter() - t
    print(target, round(elapsed, 2), round(count / elapsed, 1), "fps", flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("name", choices=list(boxes))
    parser.add_argument("file", nargs="+", type=Path)
    parser.add_argument("--base", choices=["detail", "performance"], default="detail")
    args = parser.parse_args()
    mx.set_cache_limit(400 * 1024**2)
    pipe = MuseTalkPipeline.from_pretrained_mlx(lab / "muse")
    for path in args.file:
        render(pipe, args.name, path, lab / f"{args.name}-{path.stem}-{args.base}.mp4")
