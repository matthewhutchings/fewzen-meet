"""Compare an extra MuseTalk 1.5 pass on registered 1080p30 fixed-camera films."""

import argparse
import json
from pathlib import Path
import subprocess
from time import perf_counter

import cv2
import mlx.core as mx
import numpy as np
from mouth import (
    MuseTalkPipeline,
    boxes,
    lab,
    encode,
    log_mel_spectrogram,
    get_whisper_chunk,
    N_SAMPLES,
)


def benchmark(pipe, name, src, dest, batch_size=4):
    clip = cv2.VideoCapture(str(src))
    n = int(clip.get(cv2.CAP_PROP_FRAME_COUNT))
    if (clip.get(3), clip.get(4), clip.get(5)) != (1920, 1080, 30) or not n:
        raise ValueError("Use the fixed camera 1080p30 take")
    start = perf_counter()
    raw = subprocess.check_output(
        [
            "ffmpeg",
            "-v",
            "error",
            "-i",
            str(src),
            "-vn",
            "-ar",
            "16000",
            "-ac",
            "1",
            "-f",
            "f32le",
            "-",
        ]
    )
    samples = np.frombuffer(raw, "<f4")[: round(n * 16000 / 30)]
    if abs(len(samples) / 16000 - n / 30) > 0.035:
        raise ValueError("Missing speech samples")
    samples = np.pad(samples, (0, max(0, int(np.ceil(n * 16000 / 30)) - len(samples))))
    enc = [
        pipe.whisper_encoder(
            log_mel_spectrogram(mx.array(samples[k : k + N_SAMPLES])).astype(mx.float16)
        )
        for k in range(0, len(samples), N_SAMPLES)
    ]
    chunks = get_whisper_chunk(mx.concatenate(enc, axis=1), len(samples) + 1, fps=30)[
        :n
    ].astype(mx.float16)
    mx.eval(chunks)
    # Project the calibrated portrait box through the fixed upper-body lens.
    scale = 1080 / 700
    x, y, r, b, lip = boxes[name]
    x, r = [round(960 + (v - 512) * scale) for v in (x, r)]
    y, b, lip = [round((v - 5) * scale) for v in (y, b, lip)]
    yy, xx = np.mgrid[y:b, x:r]
    d = ((xx - 960) / (60 * scale)) ** 2 + ((yy - lip - 5) / (40 * scale)) ** 2
    mask = np.clip((1.18 - d) / 0.66, 0, 1).astype("f")[:, :, None]
    mask *= mask * (3 - 2 * mask)
    tmp = dest.with_suffix(".part.mp4")
    cmd = [
        "ffmpeg",
        "-y",
        "-v",
        "error",
        "-f",
        "rawvideo",
        "-s",
        "1920x1080",
        "-pix_fmt",
        "bgr24",
        "-r",
        "30",
        "-i",
        "-",
        "-i",
        str(src),
        "-map",
        "0:v",
        "-map",
        "1:a",
        "-c:a",
        "copy",
        "-c:v",
        "libx264",
        "-preset",
        "veryfast",
        "-crf",
        "13",
        "-pix_fmt",
        "yuv420p",
        "-threads",
        "4",
        str(tmp),
    ]
    times = []
    with subprocess.Popen(cmd, stdin=subprocess.PIPE) as proc:
        for k in range(0, n, batch_size):
            batch = chunks[k : k + batch_size]
            frames = [clip.read()[1] for _ in range(len(batch))]
            crops = [
                cv2.resize(img[y:b, x:r], (256, 256), interpolation=cv2.INTER_CUBIC)
                for img in frames
            ]
            t = perf_counter()
            latent = encode(pipe, crops)
            mx.eval(latent)
            faces = pipe.generate_faces(latent, batch)
            times.append(perf_counter() - t)
            for im, face in zip(frames, faces, strict=True):
                patch = cv2.resize(
                    face, (r - x, b - y), interpolation=cv2.INTER_LANCZOS4
                )
                im[y:b, x:r] = np.rint(mask * patch + (1 - mask) * im[y:b, x:r])
                proc.stdin.write(im.tobytes())
            if k % 24 == 0:
                print(name, k, n, round(perf_counter() - start, 2), flush=True)
    clip.release()
    if proc.returncode:
        raise RuntimeError("Encoding error")
    tmp.replace(dest)
    seconds = perf_counter() - start
    return dict(
        frames=n,
        seconds=seconds,
        fps=n / seconds,
        rtf=seconds * 30 / n,
        first_batch=times[0],
        neural_seconds=sum(times),
        batch_size=batch_size,
        peak_mlx_gb=mx.get_peak_memory() / 1e9,
    )


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("root", type=Path)
    args = parser.parse_args()
    out = args.root / "musetalk"
    out.mkdir(exist_ok=True)
    mx.set_cache_limit(450 * 1024**2)
    t = perf_counter()
    pipe = MuseTalkPipeline.from_pretrained_mlx(lab / "muse")
    report = dict(load_seconds=perf_counter() - t)
    for portrait in ["business", "studio"]:
        report[portrait] = benchmark(
            pipe,
            portrait,
            args.root / portrait / "presenter.mp4",
            out / (portrait + ".mp4"),
        )
        print(report[portrait], flush=True)
        (out / "performance.json").write_text(json.dumps(report, indent=2))
