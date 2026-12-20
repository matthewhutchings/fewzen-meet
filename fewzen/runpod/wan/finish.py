"""Convert one native Wan shot to 30 fps with RIFE 4.26 at exact presentation times."""

import argparse
import subprocess
import sys
from pathlib import Path


def positions(frame_count, source_rate=16, output_rate=30):
    """Yield the left source frame and interpolation fraction for each output frame."""
    for index in range(round(frame_count * output_rate / source_rate)):
        left, frac = divmod(index * source_rate, output_rate)
        yield left, frac / output_rate if left < frame_count - 1 else 0.0


def finish(source, target, rife, narration):
    import cv2
    import torch

    sys.path.insert(0, str(rife.resolve()))
    from rife_arch import IFNet

    device = (
        "cuda"
        if torch.cuda.is_available()
        else "mps"
        if torch.backends.mps.is_available()
        else "cpu"
    )
    model = IFNet(arch_ver="4.26")
    weights = torch.load(rife / "rife426.pth", map_location="cpu", weights_only=True)
    keys = model.state_dict().keys()
    model.load_state_dict({k: v for k, v in weights.items() if k in keys})
    model = model.eval().to(device)

    def tensor(im):
        return (
            torch.from_numpy(im).to(device).permute(2, 0, 1).unsqueeze(0).float() / 255
        )

    reader = cv2.VideoCapture(str(source))
    count = int(reader.get(cv2.CAP_PROP_FRAME_COUNT))
    if reader.get(cv2.CAP_PROP_FPS) != 16 or count < 2:
        reader.release()
        raise ValueError("Expected a single 16 fps take")

    def read():
        ok, frame = reader.read()
        if not ok:
            raise ValueError("Incomplete source")
        return frame, tensor(frame)

    temporary = target.with_suffix(".partial.mp4")
    if target.exists() or temporary.exists():
        reader.release()
        raise FileExistsError("Choose an unused destination")
    try:
        current, left = read()
        following, right = read()
        h, w = current.shape[:2]
        cmd = [
            "ffmpeg",
            "-n",
            "-v",
            "error",
            "-f",
            "rawvideo",
            "-s",
            f"{w}x{h}",
            "-r",
            "30",
            "-pix_fmt",
            "bgr24",
            "-i",
            "-",
            "-i",
            str(narration or source),
            "-map",
            "0:v",
            "-map",
            "1:a:0?",
            "-c:v",
            "libx264",
            "-crf",
            "10",
            "-pix_fmt",
            "yuv420p",
            "-preset",
            "fast",
            "-c:a",
            "aac",
            "-b:a",
            "192k",
            "-movflags",
            "+faststart",
            str(temporary),
        ]
        index = 0
        with (
            torch.inference_mode(),
            subprocess.Popen(cmd, stdin=subprocess.PIPE) as proc,
        ):
            for i, fraction in positions(count):
                if i != index:
                    current, left = following, right
                    if i + 1 < count:
                        following, right = read()
                    index = i
                if fraction == 0:
                    out = current
                else:
                    mid = model(
                        left,
                        right,
                        timestep=fraction,
                        training=False,
                        fastmode=True,
                        ensemble=False,
                    )
                    out = (
                        mid[0]
                        .permute(1, 2, 0)
                        .mul(255)
                        .round()
                        .clamp(0, 255)
                        .byte()
                        .cpu()
                        .numpy()
                    )
                proc.stdin.write(out.tobytes())
        if proc.returncode:
            raise RuntimeError("ffmpeg failed")
        temporary.replace(target)
    finally:
        reader.release()
        temporary.unlink(missing_ok=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("target", type=Path)
    parser.add_argument(
        "--rife",
        type=Path,
        required=True,
        help="Trusted local directory with rife_arch.py and rife426.pth",
    )
    parser.add_argument(
        "--narration", type=Path, help="Override the take audio with an original WAV"
    )
    args = parser.parse_args()
    finish(args.source, args.target, args.rife, args.narration)
