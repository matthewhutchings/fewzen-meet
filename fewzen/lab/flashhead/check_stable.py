"""Regression checks for the local Stable lip renderer and encoded outputs."""

from unittest.mock import patch

import numpy as np
from accelerate import lab
from evaluation.motion import read
from oral import LOWER, UPPER

from flashhead.check_mouth import audio_hash
from flashhead.finish import opening
from flashhead.stable import LipHistory, StableMouth, lip_mask, seal
from flashhead.trials import LINES


def verify_history(mouth: StableMouth, face: np.ndarray) -> None:
    """Check that previous texture cannot bleed into visible teeth or a new line."""
    p = mouth.mesh3d(face)
    shape = opening(p[:, :2])
    x, y = shape.cx, shape.cy
    pixels = face[y - 26 : y + 28, x - 50 : x + 50].copy()
    history = LipHistory()
    first = pixels.copy()
    history.apply(first, p, shape)
    np.testing.assert_array_equal(first, pixels)
    # Slightly change lighting. The correction must stay on the lip surfaces.
    darker = np.maximum(pixels, 4) - 4
    before = darker.copy()
    history.apply(darker, p, shape)
    changed = np.any(darker != before, axis=2)
    np.testing.assert_equal(changed.any(), desired=True)
    np.testing.assert_equal(changed[lip_mask(p, shape) == 0].any(), desired=False)
    np.testing.assert_equal(changed[shape.distance >= 0].any(), desired=False)
    # A closed mouth with subpixel overlap still has valid lip detail.
    closed = p.copy()
    closed[14, 1] = closed[13, 1] - 0.2
    measured = seal(closed)
    np.testing.assert_array_equal(measured[UPPER, 1], measured[LOWER, 1])
    np.testing.assert_equal(opening(measured[:, :2]).gap, 0)
    hidden = face.copy()
    mouth.render(hidden, measured[:, :2], (1.0, 0.0, 0.0))
    np.testing.assert_array_equal(hidden, face)
    # A missing or invalid track must invalidate any old pose and texture.
    mouth.apply(face.copy())
    with patch.object(mouth, "mesh3d", return_value=None):
        np.testing.assert_array_equal(mouth.apply(face.copy()), face)
    np.testing.assert_equal(mouth.lips.previous, None)
    np.testing.assert_equal(mouth.anchor, None)
    cues = np.zeros((1, 3), "f")
    audio = np.zeros(640, "f")
    start = next(mouth.frames([face], audio, [], cues=cues))
    mouth.apply(face.copy(), (0.0, 1.0, 0.0))
    restart = next(mouth.frames([face], audio, [], cues=cues))
    np.testing.assert_array_equal(start, restart)


if __name__ == "__main__":
    for portrait in ("business", "studio", "relaxed"):
        for line in LINES:
            stem = f"{portrait}-contact-{line}-performance"
            np.testing.assert_equal(
                audio_hash(lab / f"{stem}-restore.mp4"),
                audio_hash(lab / f"{stem}-stable.mp4"),
            )
        frames = read(lab / f"{portrait}-contact-calls-performance-driver.mp4")
        verify_history(StableMouth(portrait), frames[4])
