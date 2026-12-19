"""Count estimated lip seals in encoded P, B and M windows on the new lines."""

import json
import logging
from pathlib import Path

import cv2
import numpy as np
from oral import CONTACT_LEAD, FPS, LipTracker, lab, speech_cues

from flashhead.finish import CLOSED
from flashhead.trials import LINES

WINDOW = 0.060
log = logging.getLogger(__name__)


def measure(path: Path, tracker: LipTracker, phones: list) -> tuple[int, int]:
    """Use a fresh landmark pass on the delivered pixels, including compression."""
    cap = cv2.VideoCapture(str(path))
    gaps = []
    try:
        for _ in range(int(cap.get(cv2.CAP_PROP_FRAME_COUNT))):
            ok, frame = cap.read()
            if not ok or (points := tracker.mesh(frame[:512, 256:768])) is None:
                msg = f"Missing or untracked frame in {path}"
                raise ValueError(msg)
            gaps.append(points[14, 1] - points[13, 1])
    finally:
        cap.release()
    if not gaps:
        raise FileNotFoundError(path)
    return count_seals(gaps, phones)


def count_seals(gaps: list[float], phones: list) -> tuple[int, int]:
    """Count P/B/M timing windows containing a complete lip seal."""
    closed = np.array(gaps) <= CLOSED
    positions = np.arange(len(closed))
    previous = hits = count = 0
    for phone, end in phones:
        center = (previous + end) * FPS / 2 - CONTACT_LEAD
        previous = end
        if phone in {"p", "b", "m"}:
            count += 1
            hits += int(closed[np.abs(positions - center) <= FPS * WINDOW].any())
    return hits, count


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO, format="%(message)s")
    model = LipTracker()
    for version in ("driver", "trained", "adaptive", "restore", "stable"):
        results = {}
        for line in LINES:
            filename = f"contact-{line}"
            timings = speech_cues(lab / "samples" / f"{filename}.wav")
            if not timings:
                raise ValueError(filename)
            for portrait in ("business", "studio", "relaxed"):
                prefix = f"{portrait}-{filename}-performance"
                results[prefix] = measure(
                    lab / f"{prefix}-{version}.mp4", model, timings
                )
        total = np.sum(list(results.values()), axis=0)
        log.info("%s %d/%d %s", version, *total, json.dumps(results))
