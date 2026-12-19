"""Complement THEval with paired moving-lip texture and temporal checks."""

import json
from pathlib import Path

import cv2
import numpy as np
from flashhead.articulation import shape_contacts
from flashhead.check_contacts import count_seals
from flashhead.finish import CLOSED, DX, opening
from flashhead.lips import BOTTOM, TOP
from flashhead.render import SAMPLES, read_audio
from flashhead.trials import LINES
from oral import LOWER, UPPER, LipTracker, contacts, lab, speech_cues

# Measure the eroded vermilion region on each variant. This score tests the
# fine structure of the lips rather than the width of the mouth or teeth.
EDGE = TOP + BOTTOM[::-1]
INNER = UPPER + LOWER[::-1]
Y, X = np.mgrid[:128, :160].astype("f")
ORIGIN = np.array([176, 216], "f")
MIN_AREA = 5
CENTRAL_HALF_WIDTH, INNER_MARGIN, CROWN_HEIGHT = 11, 0.2, 7
ENAMEL_GREEN, RED_EXCESS = 87, 49
LARGE_STEP = 8
STRONG_CUE = 0.7
MIN_OVERLAP = 0.95
OUT = lab / "mouth-model/theval"
VERSIONS = ("adaptive", "restore", "stable")


def surface(p: np.ndarray) -> np.ndarray:
    """Exclude teeth and boundary pixels, which would inflate edge energy."""
    mask = np.zeros(Y.shape, dtype=np.uint8)
    cv2.fillPoly(mask, [p[EDGE].round().astype(np.int32)], 1)
    cv2.fillPoly(mask, [p[INNER].round().astype(np.int32)], 0)
    return cv2.erode(mask, np.ones((3, 3), np.uint8)).astype(bool)


def read(path: Path) -> list[np.ndarray]:
    """Read registered portrait patches once."""
    cap = cv2.VideoCapture(str(path))
    try:
        count = int(cap.get(cv2.CAP_PROP_FRAME_COUNT))
        frames = []
        for _ in range(count):
            ok, frame = cap.read()
            if not ok:
                raise OSError(path)
            frames.append(frame[:512, 256:768].copy())
        if not frames:
            raise FileNotFoundError(path)
        return frames
    finally:
        cap.release()


def gray(frame: np.ndarray) -> np.ndarray:
    """Crop the same region of every registered face."""
    return cv2.cvtColor(frame[216:344, 176:336], cv2.COLOR_BGR2GRAY).astype("f")


def visible_enamel(frame: np.ndarray, points: np.ndarray) -> bool:
    """Look for a small, light, low-redness patch inside the upper lip."""
    shape = opening(points)
    if shape is None or shape.gap <= CLOSED:
        return False
    x, y = shape.cx, shape.cy
    patch = frame[y - 26 : y + 28, x - 50 : x + 50].astype("f")
    _, green, red = cv2.split(patch)
    middle = (
        (abs(DX) < CENTRAL_HALF_WIDTH)
        & (shape.distance > INNER_MARGIN)
        & (shape.depth < CROWN_HEIGHT)
    )
    enamel = middle & (green > ENAMEL_GREEN) & ((red - green) < RED_EXCESS)
    return bool(enamel.sum() >= MIN_AREA)


def measure(path: Path, tracker: LipTracker, phones: list, labial: np.ndarray) -> dict:
    """Measure each delivered clip in its own pose, with identical settings."""
    previous = None
    changes = []
    gaps = []
    exposed = 0
    for frame, contact in zip(read(path), labial, strict=True):
        points = tracker.mesh(frame)
        if points is None:
            raise ValueError(path)
        gaps.append(float(points[14, 1] - points[13, 1]))
        exposed += int(contact and visible_enamel(frame, points))
        points -= ORIGIN
        mask = surface(points)
        current = gray(frame)
        if previous is not None:
            old_points, before, old_mask = previous
            speed = np.linalg.norm(points[EDGE] - old_points[EDGE], axis=1).mean()
            # Aperture differs across engines, so forcing a shared flow would
            # include teeth in a lip mask whenever the jaw moves differently.
            flow = cv2.calcOpticalFlowFarneback(
                current, before, None, 0.5, 3, 11, 4, 5, 1.1, 0
            )
            u, v = X + flow[:, :, 0], Y + flow[:, :, 1]
            common = mask & (
                cv2.remap(old_mask.astype("f"), u, v, cv2.INTER_LINEAR) > MIN_OVERLAP
            )
            if not common.any():
                raise ValueError(path)
            high = current - cv2.GaussianBlur(current, (5, 5), 0.75)
            diff = current - cv2.remap(before, u, v, cv2.INTER_LINEAR)
            changes.append(
                [speed, np.abs(high[mask]).mean(), np.abs(diff[common]).mean()]
            )
        previous = points, current, mask
    values = np.stack(changes)
    rapid = values[:, 0] >= np.quantile(values[:, 0], 0.75)
    slow = values[:, 0] <= np.quantile(values[:, 0], 0.25)
    hits, expected = count_seals(gaps, phones)
    return {
        "moving_pairs": int(rapid.sum()),
        "pairs": len(values),
        "contrast_fast": float(values[rapid, 1].mean()),
        "contrast_all": float(values[:, 1].mean()),
        "temporal_change": float(values[:, 2].mean()),
        "temporal_slow": float(values[slow, 2].mean()),
        "temporal_fast": float(values[rapid, 2].mean()),
        "jumps": int((abs(np.diff(gaps)) > LARGE_STEP).sum()),
        "aperture_acceleration": float(abs(np.diff(gaps, 2)).mean()),
        "seals": hits,
        "expected": expected,
        "exposed": exposed,
        "labial": int(labial.sum()),
    }


def compare(stem: str, tracker: LipTracker) -> dict:
    """Match the three versions on the same phrase and F/V timings."""
    sample = (
        lab / "samples" / f"{stem.split('-', 1)[1].removesuffix('-performance')}.wav"
    )
    audio, count, _ = read_audio(sample)
    phones = speech_cues(sample)
    if not phones:
        raise ValueError(sample)
    labial = (
        shape_contacts(contacts(audio[: count * SAMPLES], phones))[:, 1] > STRONG_CUE
    )
    return {
        mode: measure(lab / f"{stem}-{mode}.mp4", tracker, phones, labial)
        for mode in VERSIONS
    }


if __name__ == "__main__":
    mesh = LipTracker()
    report = {}
    for portrait in ("business", "studio", "relaxed"):
        for line in LINES:
            clip = f"{portrait}-contact-{line}-performance"
            report[clip] = compare(clip, mesh)
    OUT.mkdir(parents=True, exist_ok=True)
    (OUT / "motion.json").write_text(json.dumps(report, indent=2, allow_nan=False))
