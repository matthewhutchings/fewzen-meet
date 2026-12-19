"""Standalone comparison on the trial pod. Does not change the live renderer."""

import math
import subprocess
import sys
import time
from pathlib import Path

sys.path.insert(0, "/tmp/pro")

import flash_head.src.pipeline.flash_head_pipeline as flash
import numpy as np
import torch


@torch.inference_mode()
def render(path, width=512, height=512):
    flash.COMPILE_MODEL = flash.COMPILE_VAE = False
    start = time.monotonic()
    root = Path(".fewzen-avatar/flash-weights")
    raw = subprocess.check_output(
        [
            "ffmpeg",
            "-v",
            "error",
            "-i",
            str(path),
            "-ac",
            "1",
            "-ar",
            "16000",
            "-f",
            "f32le",
            "-",
        ]
    )
    audio = np.frombuffer(raw, dtype="<f4")
    square = width == height
    block = 33 if square else 25
    stride = block - 5
    count = math.ceil(len(audio) / 640)
    blocks = max(1, math.ceil((count - 5) / stride))
    length = blocks * stride + 5
    audio = np.pad(audio, (0, length * 640 - len(audio)))
    pipe = flash.FlashHeadPipeline(
        checkpoint_dir=str(root / "SoulX-FlashHead-1_3B"),
        model_type="pro",
        wav2vec_dir=str(root / "wav2vec2-base-960h"),
        device="cuda",
        param_dtype=torch.bfloat16,
    )
    reference = path.with_name("reference.jpg")
    pipe.prepare_params(
        cond_image_path_or_dir=(
            str(reference) if reference.is_file() else "portrait.jpg"
        )
        if square and width >= 640
        else "business-source.png",
        target_size=(height, width),
        frame_num=block,
        motion_frames_num=5,
        sampling_steps=4,
        seed=9999 if square else 42,
        color_correction_strength=0.8 if square else 0.0,
        shift=5.0,
        use_face_crop=False,
    )
    features = pipe.preprocess_audio(audio, sr=16000, fps=25).cpu()
    assert len(features) == length
    idx = (torch.arange(length)[:, None] + torch.arange(-2, 3)).clamp_(0, length - 1)
    out = path.with_suffix(".mp4")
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
        f"{width}x{height}",
        "-r",
        "25",
        "-i",
        "-",
        "-i",
        str(path),
        "-c:v",
        "libx264",
        "-preset",
        "fast",
        "-crf",
        "14",
        "-pix_fmt",
        "yuv420p",
        "-c:a",
        "aac",
        "-b:a",
        "160k",
        "-movflags",
        "+faststart",
        str(out),
    ]
    n = 0
    with subprocess.Popen(cmd, stdin=-1) as enc:
        for i in range(blocks):
            embedding = (
                features[idx[i * stride : i * stride + block]].unsqueeze(0).cuda()
            )
            video = pipe.generate(embedding)
            assert torch.isfinite(video).all()
            rgb = (
                ((video + 1) * 127.5)
                .clamp_(0, 255)
                .round()
                .byte()
                .permute(1, 2, 3, 0)
                .cpu()
                .numpy()
            )
            assert rgb.shape == (block, height, width, 3)
            frames = rgb[5 if i else 0 :][: count - n]
            enc.stdin.write(frames.tobytes())
            n += len(frames)
            print(
                n,
                count,
                round(time.monotonic() - start, 2),
                torch.cuda.max_memory_allocated() // 1048576,
                flush=True,
            )
    if n != count or enc.returncode:
        raise RuntimeError("Incomplete output")


if __name__ == "__main__":
    render(Path(sys.argv[1]), *map(int, sys.argv[2:]))
