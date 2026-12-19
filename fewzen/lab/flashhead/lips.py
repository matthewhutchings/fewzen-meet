"""Sample fine reflectance from two separate, moving lip surfaces."""

from pathlib import Path

import cv2
import numpy as np
from oral import LOWER, UPPER, lab, ramp

from flashhead.appearance import LearnedMouth
from flashhead.finish import DX, DY, Cue, Opening, opening
from flashhead.restoration import Restoration

TOP = [61, 185, 40, 39, 37, 0, 267, 269, 270, 409, 291]
BOTTOM = [61, 146, 91, 181, 84, 17, 314, 405, 321, 375, 291]
MIDDLE = 5
SCALE = 1122 / 512
OFFSET = 36
ROOT = Path(__file__).resolve().parents[3]


def arclength(row: np.ndarray) -> np.ndarray:
    """Measure along the curved lip in 3D, pinning the seam and both corners."""
    segment = np.linalg.norm(np.diff(row, axis=0), axis=1)
    arc = np.r_[0.0, np.cumsum(segment)]
    arc -= arc[MIDDLE]
    return arc / np.where(arc < 0, max(-arc[0], 1), max(arc[-1], 1))


def along(x: np.ndarray, row: np.ndarray) -> np.ndarray:
    """Interpolate a projected contour without extrapolating at the corners."""
    return np.interp(x, row[:, 0], row[:, 1]).astype("f")


class LipSurface:
    """Project a narrow band of texture, leaving the lip shape and colour animated."""

    def __init__(self, original: np.ndarray, reference: np.ndarray) -> None:
        """Discard the photograph's lighting, base colour and resting expression."""
        self.reference = reference
        # Work in the native-resolution square. Remove low frequencies before
        # projection so the original closed mouth cannot ghost across a vowel.
        crop = original[600:860, 400:720]
        gray = cv2.cvtColor(crop, cv2.COLOR_BGR2GRAY).astype("f")
        filtered = cv2.GaussianBlur(gray, (7, 7), 0.85)
        detail = filtered - cv2.GaussianBlur(filtered, (21, 21), 3.2)
        self.detail = np.clip(detail, -12, 12)

    def strip(
        self, p: np.ndarray, shape: Opening, inner: list, outer: list, sign: int
    ) -> np.ndarray:
        """Track each lip independently including head turn and jaw opening."""
        lip, edge = p[inner], p[outer]
        mid = (lip + edge) * 0.5
        if np.any(np.diff(lip[:, 0]) <= 0) or np.any(np.diff(edge[:, 0]) <= 0):
            return np.zeros_like(DX)
        x = DX[0] + shape.cx
        y = DY + shape.cy
        depth = (y - along(x, lip)) * sign
        thickness = (along(x, edge) - along(x, lip)) * sign
        fraction = depth / np.maximum(thickness, 2)
        s = np.interp(x, mid[:, 0], arclength(mid))
        ref_lip, ref_edge = self.reference[inner], self.reference[outer]
        center = (ref_lip + ref_edge) * 0.5
        rx = np.interp(s, arclength(center), center[:, 0]).astype("f")
        seam = along(rx, ref_lip)
        ry = seam + fraction * (along(rx, ref_edge) - seam)
        tx = (rx + 0.5) * SCALE - 0.5 - 400
        ty = (ry + OFFSET + 0.5) * SCALE - 0.5 - 600
        surface = cv2.remap(
            self.detail,
            np.broadcast_to(tx, ty.shape).astype("f"),
            ty.astype("f"),
            cv2.INTER_LINEAR,
        )
        # Keep away from both inner seams, including the resting shadow.
        coverage = ramp((depth - 0.25) / 1.8) * ramp((abs(ry - seam) - 1.25) / 1.8)
        coverage *= ramp((thickness + 2.4 - depth) / 3.0) * ramp((thickness - 1) / 3)
        coverage *= ramp((0.98 - abs(s)) / 0.24)
        return surface * coverage

    def apply(
        self, face: np.ndarray, points: np.ndarray, *, shape: Opening | None = None
    ) -> None:
        """Leave enamel, tongue and surrounding face outside both surface strips."""
        if shape is None:
            shape = opening(points[:, :2])
        if shape is None:
            return
        x, y = shape.cx, shape.cy
        upper = self.strip(points, shape, UPPER, TOP, -1)
        lower = self.strip(points, shape, LOWER, BOTTOM, 1)
        residual = 0.82 * upper + 0.88 * lower
        patch = face[y - 26 : y + 28, x - 50 : x + 50]
        patch[:] = np.clip(patch + residual[:, :, None] + 0.5, 0, 255).astype("uint8")


class RestoredMouth(LearnedMouth):
    """Reuse the landmark pass and CPU worker from the adaptive renderer."""

    def __init__(self, name: str) -> None:
        """Register texture once per portrait against its original pixels."""
        from widescreen import sets

        super().__init__(adaptive=True)
        self.restoration = Restoration()
        _, file, top = next(item for item in sets if item[0] == name)
        source = cv2.imread(str(ROOT / file))
        bg = cv2.imread(str(lab / f"{name}-source.png"))
        reference = self.mesh3d(bg[:512, 256:768])
        self.surface = None
        if (
            source is not None
            and source.shape[:2] == (1402, 1122)
            and reference is not None
        ):
            self.surface = LipSurface(source[top : top + 1122], reference)

    def apply(self, im: np.ndarray, contact: Cue = (0.0, 0.0, 0.0)) -> np.ndarray:
        """Restore fine texture on current geometry without averaging frames."""
        p = self.mesh3d(im)
        if p is not None:
            self.render(im, p[:, :2], contact)
            self.restoration.apply(im)
            if self.surface is not None:
                self.surface.apply(im, p)
        return im
