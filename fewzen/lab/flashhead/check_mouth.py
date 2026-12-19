"""Verify the oral model's occlusion, speech contacts and unchanged audio."""

import argparse
import hashlib
import subprocess
from pathlib import Path

import cv2
import numpy as np
from oral import LOWER, UPPER, lab

from flashhead.appearance import LearnedMouth
from flashhead.articulation import shape_contacts
from flashhead.finish import CLOSED
from flashhead.refine import get_cues
from flashhead.render import FFMPEG

DENTAL_THRESHOLD = 0.5


def audio_hash(path: Path) -> bytes:
    """Hash the compressed sound stream without container metadata."""
    data = subprocess.check_output(  # noqa: S603 - FFmpeg is called without a shell.
        [
            FFMPEG,
            "-v",
            "error",
            "-i",
            str(path),
            "-map",
            "0:a:0",
            "-c",
            "copy",
            "-f",
            "adts",
            "-",
        ]
    )
    return hashlib.sha256(data).digest()


def check_movie(path: Path, *, adaptive: bool = False) -> tuple[int, int, int]:
    """Exercise both masking paths on the original motion before video encoding."""
    mode = "adaptive" if adaptive else "trained"
    output = path.with_name(f"{path.stem.removesuffix('-driver')}-{mode}.mp4")
    np.testing.assert_equal(audio_hash(path), audio_hash(output))
    mouth = LearnedMouth(pro="flashhead" in path.stem, adaptive=adaptive)
    cap = cv2.VideoCapture(str(path))
    cues = get_cues(path, int(cap.get(cv2.CAP_PROP_FRAME_COUNT)))
    if adaptive:
        cues = shape_contacts(cues)
    closed = changed = tip = 0
    for cue in cues:
        ok, frame = cap.read()
        np.testing.assert_equal(ok, desired=True)
        face = frame[:512, 256:768]
        p = mouth.mesh(face)
        before = face.copy()
        anchor = mouth.anchor
        mouth.render(face, p, cue)
        diff = np.any(face != before, axis=2)
        if p[14, 1] - p[13, 1] <= CLOSED:
            closed += 1
            np.testing.assert_equal(diff.any(), desired=False)
        if diff.any():
            changed += 1
            y, x = np.where(diff)
            for ids, sign in ((UPPER, 1), (LOWER, -1)):
                edge = p[ids]
                np.testing.assert_equal(
                    np.all(sign * (y - np.interp(x, edge[:, 0], edge[:, 1])) >= 0),
                    desired=True,
                )
        if cue[0] > DENTAL_THRESHOLD:
            no_tip = cue.copy()
            no_tip[0] = 0
            mouth.anchor = anchor
            mouth.render(before, p, no_tip)
            tip += int(np.any(face != before))
    cap.release()
    np.testing.assert_equal(closed > 0 and changed > 0, desired=True)
    if "thursday" in path.stem:
        np.testing.assert_equal(tip > 0, desired=True)
    return closed, changed, tip


if __name__ == "__main__":
    import logging

    logging.basicConfig(level=logging.INFO, format="%(message)s")
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--adaptive", action="store_true")
    args = parser.parse_args()
    suffix = "-adaptive.mp4" if args.adaptive else "-trained.mp4"
    files = sorted(lab.glob(f"*{suffix}"))
    if not files:
        parser.error(f"No {suffix} exports to check")
    for file in files:
        stem = file.name.removesuffix(suffix)
        original = file.with_name(stem + "-driver.mp4")
        if not original.exists():
            original = file.with_name(stem + ".mp4")
        logging.getLogger(__name__).info(
            "%s closed=%d changed=%d dental=%d",
            original.name,
            *check_movie(original, adaptive=args.adaptive),
        )
