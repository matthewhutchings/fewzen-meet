"""Drive a registered Fewzen portrait with SoulX-FlashHead Pro on Metal."""

from __future__ import annotations

import argparse
import hashlib
import logging
import math
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path
from typing import TYPE_CHECKING

import cv2
import numpy as np

if TYPE_CHECKING:
    from collections.abc import Iterable, Iterator

    from flash_head.src.pipeline.flash_head_pipeline import FlashHeadPipeline

logger = logging.getLogger(__name__)
FFMPEG = shutil.which("ffmpeg")
if FFMPEG is None:
    message = "Install ffmpeg before exporting video"
    raise FileNotFoundError(message)

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[2]
CACHE = ROOT / ".fewzen-avatar"
LAB = CACHE / "lab"
MODELS = CACHE / "flash-weights"

FPS = 25
SAMPLES = 16000 // FPS
CONTEXT = 5
BLOCK = 25  # The Wan VAE compresses each four frames after the initial frame.
STRIDE = BLOCK - CONTEXT
REGION = np.s_[28:412, 320:704]  # 384 square around all three registered faces


def read_audio(path: Path) -> tuple[np.ndarray, int, int]:
    """Pad to full model blocks and retain the original presentation length."""
    if not path.is_file():
        raise FileNotFoundError(path)
    raw = subprocess.check_output(  # noqa: S603 - fixed binary and local path
        [
            FFMPEG,
            "-nostdin",
            "-v",
            "error",
            "-i",
            str(path.resolve()),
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
    audio = np.frombuffer(raw, dtype="<f4")
    if not len(audio) or not np.isfinite(audio).all():
        msg = "Expected nonempty audio with finite samples"
        raise ValueError(msg)
    count = math.ceil(len(audio) / SAMPLES)
    blocks = max(1, math.ceil((count - CONTEXT) / STRIDE))
    padded = (blocks * STRIDE + CONTEXT) * SAMPLES
    return np.pad(audio, (0, padded - len(audio))), count, blocks


def blend_mask() -> np.ndarray:
    """Return the feathered region for the registered head crops."""
    # Keep the animated jaw and hair inside the fully opaque region and fade
    # to the untouched room, shoulders and shirt at the edges.
    y, x = np.ogrid[:384, :384]
    sides = np.minimum(x, 383 - x) / 64
    ends = np.minimum(y / 22, (383 - y) / 40)
    u = np.minimum(sides, ends).clip(0, 1).astype(np.float32)
    return (u * u * (3 - 2 * u))[:, :, None]


def write_video(
    target: Path,
    portrait: np.ndarray,
    audio: Path,
    count: int,
    chunks: Iterable[np.ndarray],
) -> None:
    """Stream the moving head into a widescreen movie and publish it atomically."""
    # Feed the original sound to ffmpeg, never the resampled, padded model input.
    mask = blend_mask()
    frame = portrait.copy()
    written = 0
    with tempfile.TemporaryDirectory(dir=target.parent) as temp:
        output = Path(temp) / "out.mp4"
        command = [
            FFMPEG,
            "-nostdin",
            "-loglevel",
            "error",
            "-f",
            "rawvideo",
            "-pix_fmt",
            "bgr24",
            "-s",
            "1024x576",
            "-r",
            str(FPS),
            "-i",
            "-",
            "-i",
            str(audio.resolve()),
            "-map",
            "0:v",
            "-map",
            "1:a:0",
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
            str(output),
        ]
        with subprocess.Popen(command, stdin=subprocess.PIPE) as encoder:  # noqa: S603
            for i, block in enumerate(chunks):
                if len(block) != BLOCK:
                    msg = "Unexpected frame count from FlashHead"
                    raise ValueError(msg)
                # The raw Pro sample led the sound by one 25 Hz frame. Hold
                # the first image for one extra frame, keeping audio intact.
                chunk = block if i else np.concatenate((block[:1], block))
                # The next block reconstructs the last five frames. Do not
                # replay them or let the audio drift at the block boundary.
                first = CONTEXT if i else 0
                for rgb in chunk[first : first + count - written]:
                    patch = cv2.resize(rgb, (384, 384), interpolation=cv2.INTER_AREA)
                    frame[REGION] = np.rint(
                        mask * patch[:, :, ::-1] + (1 - mask) * portrait[REGION]
                    )
                    encoder.stdin.write(frame.tobytes())
                    written += 1
        if encoder.returncode:
            raise subprocess.CalledProcessError(encoder.returncode, command)
        if written != count:
            msg = f"Only rendered {written} of {count} frames"
            raise ValueError(msg)
        output.replace(target)


def check_weights() -> None:
    """Verify local checkpoints before importing the external pipeline."""
    for row in (HERE / "weights.pins").read_text().splitlines():
        digest, path, _ = row.split()
        with (ROOT / path).open("rb") as f:
            if hashlib.file_digest(f, "sha256").hexdigest() != digest:
                msg = f"Invalid FlashHead model checksum for {path}"
                raise ValueError(msg)


def build_pipeline() -> FlashHeadPipeline:
    """Load Pro with the Wan decoder and the local speech encoder."""
    sys.path.insert(0, str(CACHE / "flash-mac"))
    import torch
    from flash_head.src.pipeline.flash_head_pipeline import FlashHeadPipeline
    from flash_head.wan.modules.vae import CausalConv3d
    from vae_metal import pack

    if not torch.backends.mps.is_available():
        msg = "FlashHead requires Metal on this Mac"
        raise RuntimeError(msg)
    torch.set_num_threads(4)
    pipe = FlashHeadPipeline(
        checkpoint_dir=str(MODELS / "SoulX-FlashHead-1_3B"),
        model_type="pro",
        wav2vec_dir=str(MODELS / "wav2vec2-base-960h"),
        device="mps",
        param_dtype=torch.bfloat16,
    )
    for layer in pipe.vae.model.modules():
        if isinstance(layer, CausalConv3d):
            pack(layer)
    return pipe


def generate(
    pipe: FlashHeadPipeline, audio: np.ndarray, blocks: int, start: float
) -> Iterator[np.ndarray]:
    """Yield RGB blocks with five frames of context on each continuation."""
    from unittest.mock import patch

    import torch

    embeddings = pipe.preprocess_audio(audio, sr=16000, fps=FPS).cpu()
    length = blocks * STRIDE + CONTEXT
    if len(embeddings) != length:
        msg = "Incorrect length for FlashHead audio features"
        raise ValueError(msg)
    # Five neighbouring samples per frame, including across chunk boundaries.
    idx = torch.arange(length)[:, None] + torch.arange(-2, 3)
    idx.clamp_(0, length - 1)
    for i in range(blocks):
        pos = i * STRIDE
        features = embeddings[idx[pos : pos + BLOCK]].unsqueeze(0).to("mps")
        # The pinned Mac fork still calls CUDA's timing barrier in generate().
        # Scope the Metal equivalent to this single-process inference call.
        with patch.object(torch.cuda, "synchronize", torch.mps.synchronize):
            video = pipe.generate(features)
        if not torch.isfinite(video).all().item():
            msg = "FlashHead produced invalid frames"
            raise ArithmeticError(msg)
        frames = ((video + 1) * 127.5).permute(1, 2, 3, 0).clamp(0, 255)
        rgb = frames.round().byte().cpu().numpy()
        del frames, video
        torch.mps.empty_cache()
        logger.info(
            "Block %s/%s ready in %.1fs elapsed",
            i + 1,
            blocks,
            time.monotonic() - start,
        )
        yield rgb


def main() -> None:
    """Render one or more local audio clips with the selected portrait."""
    logging.basicConfig(level=logging.INFO, format="%(message)s")
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "portrait",
        choices=["business", "studio", "relaxed"],
        default="business",
        nargs="?",
    )
    parser.add_argument(
        "audio", type=Path, nargs="*", default=[LAB / "samples/fable-0.wav"]
    )
    parser.add_argument("--engine", choices=["flashhead"], default="flashhead")
    args = parser.parse_intermixed_args()
    for path in args.audio:
        if not path.is_file():
            parser.error(f"Audio file not found: {path}")
    portrait = cv2.imread(str(LAB / f"{args.portrait}-source.png"))
    if portrait is None or portrait.shape != (576, 1024, 3):
        parser.error("Rebuild portraits with bash fewzen/lab/prepare_performance.sh")

    start = time.monotonic()
    logger.info("Checking SoulX-FlashHead Pro weights")
    check_weights()
    import torch

    with torch.inference_mode(), tempfile.TemporaryDirectory(dir=LAB) as temp:
        pipe = build_pipeline()
        image = Path(temp) / "portrait.png"
        if not cv2.imwrite(str(image), portrait[REGION]):
            msg = "Cannot save the reference crop"
            raise OSError(msg)
        logger.info("Preparing %s with FlashHead Pro on Metal", args.portrait)
        pipe.prepare_params(
            cond_image_path_or_dir=str(image),
            target_size=(384, 384),
            frame_num=BLOCK,
            motion_frames_num=CONTEXT,
            sampling_steps=4,
            seed=42,
            shift=5.0,
            use_face_crop=False,
        )
        torch.mps.synchronize()
        torch.mps.empty_cache()
        for path in args.audio:
            audio, count, blocks = read_audio(path)
            pipe.reset_person_name()
            target = LAB / f"{args.portrait}-{path.stem}-flashhead.mp4"
            logger.info("Rendering %s frames for %s", count, path.name)
            write_video(
                target, portrait, path, count, generate(pipe, audio, blocks, start)
            )
            elapsed = time.monotonic() - start
            logger.info(
                "%s · %.1fs elapsed · %.2f fps", target, elapsed, count / elapsed
            )
            start = time.monotonic()


if __name__ == "__main__":
    main()
