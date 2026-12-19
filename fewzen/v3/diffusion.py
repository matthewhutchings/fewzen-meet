"""Generate the entire portrait including shoulders, without a face patch."""

import logging
import subprocess
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "lab/flashhead"))
import render as model


def render(folder):
    logging.basicConfig(level=logging.INFO, format="%(message)s")
    start = time.monotonic()
    model.check_weights()
    import torch

    audio, count, blocks = model.read_audio(folder / "narration.wav")
    size = 384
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
            cond_image_path_or_dir=str(folder / "reference.png"),
            target_size=(size, size),
            frame_num=model.BLOCK,
            motion_frames_num=model.CONTEXT,
            sampling_steps=4,
            seed=42,
            shift=5.0,
            use_face_crop=False,
        )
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
    render(Path(sys.argv[1]).resolve())
