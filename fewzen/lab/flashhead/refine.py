"""Refine the mouth in local 1024 x 576 FlashHead exports, preserving audio."""

from __future__ import annotations

import argparse
import logging
import re
import subprocess
import tempfile
import time
from pathlib import Path

import cv2
import numpy as np
from oral import LipTracker, contacts, lab, speech_cues

from flashhead.appearance import MATERIALS, LearnedMouth
from flashhead.articulation import shape_contacts
from flashhead.finish import refine
from flashhead.render import FFMPEG, FPS, SAMPLES, read_audio

WIDTH, HEIGHT, FPS_TOLERANCE = 1024, 576, 0.01
log = logging.getLogger(__name__)


def get_cues(source: Path, frames: int) -> np.ndarray:
    """Only use Fable/Kokoro phonemes when the actual soundtrack matches."""
    match = re.fullmatch(
        r"(?:business|studio|relaxed)-(.+)-(?:flashhead(?:-512)?|(?:performance|detail)(?:-driver)?)",
        source.stem,
    )
    if match and source.resolve().parent == lab.resolve():
        sample = lab / "samples" / (match[1] + ".wav")
        if sample.is_file() and (phones := speech_cues(sample)):
            ref, count, _ = read_audio(sample)
            actual, actual_count, _ = read_audio(source)
            if count == frames and abs(actual_count - count) <= 1:
                a, b = ref[: count * SAMPLES], actual[: count * SAMPLES]
                norm = np.linalg.norm(a) * np.linalg.norm(b)
                if norm > 0 and a @ b > 0.97 * norm:
                    log.info("Tongue cues verified against %s", sample.name)
                    return contacts(a, phones)
    log.info("No matching timing data. Skipping sound-specific tongue cues.")
    return np.zeros((frames, 3), dtype=np.float32)


def process(source: Path, tracker: LipTracker) -> Path:
    """Write a new sibling movie, leaving the source and its audio intact."""
    start = time.monotonic()
    if not source.is_file() or source.suffix.lower() != ".mp4":
        raise FileNotFoundError(source)
    cap = cv2.VideoCapture(str(source))
    trained = isinstance(tracker, LearnedMouth)
    tracker.anchor = None
    suffix = "trained" if trained else "refined"
    if trained and tracker.adaptive:
        suffix = "adaptive"
    dest = source.with_name(f"{source.stem}-{suffix}.mp4")
    try:
        count = int(cap.get(cv2.CAP_PROP_FRAME_COUNT))
        if (
            count < 1
            or cap.get(cv2.CAP_PROP_FRAME_WIDTH) != WIDTH
            or cap.get(cv2.CAP_PROP_FRAME_HEIGHT) != HEIGHT
            or abs(cap.get(cv2.CAP_PROP_FPS) - FPS) > FPS_TOLERANCE
        ):
            msg = "Expected a Fewzen FlashHead export at 1024 x 576 and 25 fps"
            raise ValueError(msg)
        cues = get_cues(source, count)
        if trained and tracker.adaptive:
            cues = shape_contacts(cues)
        with tempfile.TemporaryDirectory(dir=source.parent) as temp:
            staged = Path(temp) / "out.mp4"
            command = [
                FFMPEG,
                "-nostdin",
                "-v",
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
                str(source.resolve()),
                "-map",
                "0:v",
                "-map",
                "1:a:0",
                "-c:a",
                "copy",
                "-c:v",
                "libx264",
                "-crf",
                "9",
                "-preset",
                "veryfast",
                "-pix_fmt",
                "yuv420p",
                "-movflags",
                "+faststart",
                str(staged),
            ]
            with subprocess.Popen(command, stdin=subprocess.PIPE) as encoder:  # noqa: S603
                for cue in cues:
                    ok, frame = cap.read()
                    if not ok:
                        msg = "Incomplete video"
                        raise OSError(msg)
                    face = frame[:512, 256:768]
                    if trained:
                        tracker.apply(face, cue)
                    else:
                        refine(face, tracker.mesh(face), cue)
                    encoder.stdin.write(frame.tobytes())
            if encoder.returncode:
                raise subprocess.CalledProcessError(encoder.returncode, command)
            staged.replace(dest)
    finally:
        cap.release()
    log.info("%s · %d frames in %.2fs", dest, count, time.monotonic() - start)
    return dest


def main() -> None:
    """Polish one or more existing renders without re-running the generator."""
    logging.basicConfig(level=logging.INFO, format="%(message)s")
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument(
        "--trained",
        action="store_true",
        help="Use the locally learned dental and tongue materials",
    )
    mode.add_argument(
        "--adaptive",
        action="store_true",
        help="Preserve original shadows while adding learned oral detail",
    )
    parser.add_argument(
        "video", nargs="*", type=Path, default=[lab / "business-fable-0-flashhead.mp4"]
    )
    args = parser.parse_args()
    trained = args.trained or args.adaptive
    if trained and not MATERIALS.is_file():
        parser.error("Run ./Fewzen.command --train-mouth first.")
    tracker = (
        LearnedMouth(pro=True, adaptive=args.adaptive) if trained else LipTracker()
    )
    for path in args.video:
        if not path.is_file():
            parser.error(f"Missing {path}. Render the Pro clip first.")
        process(path, tracker)


if __name__ == "__main__":
    main()
