"""Motion-compensated lip detail and skull-relative upper incisors."""

import cv2
import numpy as np
from oral import FPS, LOWER, UPPER, ramp

from flashhead.articulation import closures
from flashhead.finish import DX, DY, Cue, Opening, opening
from flashhead.lips import BOTTOM, TOP, RestoredMouth, along

X, Y = DX + 50, DY + 26
MAX_JUMP = 12
SUBPIXEL = 0.5
SEAL_WEIGHT = 0.65
MIN_SEQUENCE = 3
SAMPLES = 16000 // FPS


def seal(points: np.ndarray) -> np.ndarray:
    """Resolve subpixel overlap at rest without inventing an opening."""
    gap = points[14, 1] - points[13, 1]
    if -SUBPIXEL <= gap < 0:
        points = points.copy()
        seam = (points[UPPER, 1] + points[LOWER, 1]) * 0.5
        points[UPPER, 1] = seam
        points[LOWER, 1] = seam
    return points


def lip_mask(p: np.ndarray, shape: Opening) -> np.ndarray:
    """Separate the two lip surfaces and exclude the entire mouth interior."""
    x = DX[0] + shape.cx
    y = DY + shape.cy
    top = y - along(x, p[TOP])
    bottom = along(x, p[BOTTOM]) - y
    outer = ramp((np.minimum(top, bottom) + 2) / 3)
    lateral = ramp((x - p[61, 0]) / 4) * ramp((p[291, 0] - x) / 4)
    mask = outer * lateral * ramp((-shape.distance - 0.55) / 1.55)
    return np.where(shape.depth < 0, -mask, mask)


def flow(current: np.ndarray, other: np.ndarray) -> np.ndarray:
    """Estimate local displacement in mouth-centred coordinates."""
    return cv2.calcOpticalFlowFarneback(current, other, None, 0.5, 2, 9, 3, 5, 1.1, 0)


class LipHistory:
    """Reproject luminance only where the same lip is visible in both frames."""

    def __init__(self) -> None:
        """Begin with no image history."""
        self.previous = None

    def apply(self, patch: np.ndarray, p: np.ndarray, shape: Opening) -> None:
        """Reject occlusions, unreliable tracking and abrupt lighting changes."""
        gray = cv2.cvtColor(patch, cv2.COLOR_BGR2GRAY).astype("f")
        mask = lip_mask(p, shape)
        center = np.array([shape.cx, shape.cy])
        previous = self.previous
        self.previous = (center, gray, mask, gray)
        if previous is None or np.max(abs(center - previous[0])) > MAX_JUMP:
            return
        _, before, last_mask, history = previous
        backward = flow(gray, before)
        u, v = X + backward[:, :, 0], Y + backward[:, :, 1]
        # Reject a backward track that does not return to the current pixel.
        forward = cv2.remap(flow(before, gray), u, v, cv2.INTER_LINEAR)
        error = ((backward + forward) ** 2).sum(axis=2)
        agreement = ramp(1 - error / 1.44)
        overlap = mask * cv2.remap(last_mask, u, v, cv2.INTER_LINEAR)
        match = np.maximum(overlap, 0) * agreement
        # The unfiltered images drive tracking. Accumulated detail never
        # determines where a point is tracked or whether it is still visible.
        warped = cv2.remap(history, u, v, cv2.INTER_CUBIC)
        delta = warped - gray
        match *= ramp((21 - abs(delta)) / 14)
        low = cv2.erode(gray, None)
        high = cv2.dilate(gray, None)
        candidate = np.clip(warped, low - 1, high + 1)
        change = 0.62 * match * (candidate - gray)
        result = gray + change
        self.previous = (center, gray, mask, result)
        # Restore subpixel contrast lost to resampling only on tracked tissue.
        # Never feed this last correction back into history.
        detail = result - cv2.GaussianBlur(result, (5, 5), 0.68)
        activity = ramp(cv2.blur(abs(delta), (3, 3)) / 1.6)
        change += match * activity * np.clip(0.49 * detail, -4, 4)
        patch[:] = np.clip(patch + change[:, :, None] + 0.5, 0, 255).astype("uint8")


class StableMouth(RestoredMouth):
    """Retain the current pose, visibility and articulation on every frame."""

    def __init__(self, name: str) -> None:
        """Register the portrait and start with an empty tracker."""
        super().__init__(name)
        self.reset_tracking()

    def reset_tracking(self) -> None:
        """Keep lip history local to a single uninterrupted performance."""
        super().reset_tracking()
        self.lips = LipHistory()

    def motion(
        self, source: np.ndarray, poses: np.ndarray, audio: np.ndarray, phones: list
    ) -> tuple[np.ndarray, np.ndarray]:
        """Ease jaw acceleration across a release, preserving P/B/M closures."""
        driven, cues = super().motion(source, poses, audio, phones)
        if not phones or len(poses) < MIN_SEQUENCE:
            return driven, cues
        original = poses[:, 19, 1] - poses[:, 20, 1]
        rest = source[0, 19, 1] - source[0, 20, 1]
        contact = closures(phones, original - rest)
        sealed = contact > SEAL_WEIGHT
        aperture = driven[:, 19, 1] - driven[:, 20, 1] - rest
        labial = cues[:, 1] * (1 - cues[:, 0])
        target = aperture + labial * np.clip(0.027 - aperture, -0.005, 0.005)
        # Use the existing sequence of 3D controls. A centred adjustment
        # preserves timing and does not buffer or mix any rendered frames.
        pad = np.pad(target, 1, mode="edge")
        eased = target + 0.19 * (pad[2:] + pad[:-2] - 2 * target)
        eased[sealed] = np.minimum(aperture[sealed], 0.0135)
        move = np.clip(eased - aperture, -0.009, 0.009)
        result = driven.copy()
        result[:, 19, 1] += 0.65 * move
        result[:, 20, 1] -= 0.35 * move
        # Use the local stress envelope for a small change in jaw excursion.
        # The lip controls still set the vowel shape. Protect the consonants
        # and use only the already scheduled next pose to anticipate releases.
        padded = np.pad(audio, (0, len(result) * SAMPLES - len(audio)))
        rms = np.sqrt(np.mean(padded.reshape(-1, SAMPLES) ** 2, axis=1))
        level = np.clip(rms / max(1e-3, np.quantile(rms, 0.93)), 0, 1.2)
        power = np.convolve(level, [0.20, 0.56, 0.24], "same")
        aperture = result[:, 19, 1] - result[:, 20, 1] - rest
        release = np.diff(aperture, append=aperture[-1])
        weight = (1 - ramp(contact)) * (1 - cues[:, :2].max(1))
        emphasis = (power - 0.47) * ramp((aperture - 0.016) / 0.02)
        offset = weight * np.clip(0.10 * release + 0.009 * emphasis, -0.006, 0.006)
        result[:, 19, 1] += 0.68 * offset
        result[:, 20, 1] -= 0.32 * offset
        return result, cues

    def _exposure(
        self,
        shape: Opening,
        p: np.ndarray,
        raw: np.ndarray,
        anchor: np.ndarray,
        contact: Cue,
    ) -> tuple[float, float]:
        """Let the lip reveal a fixed upper arch while the lower jaw moves."""
        up, lo = super()._exposure(shape, p, raw, anchor, contact)
        dental, labial, _ = contact
        scale = anchor[2]
        # Use the nasal base for the incisor edge and retain part of the
        # calibrated exposure for perspective. Respect tongue and lip contacts.
        fixed = anchor[1] + 0.50 * scale - p[13, 1]
        mix = 0.79 * ramp((shape.gap - 2) / 4) * (1 - 0.80 * ramp(labial))
        edge = up + mix * np.clip(fixed - up, -2 * scale, 2 * scale)
        limit = (0.87 - 0.34 * ramp(dental)) * shape.gap
        up = np.clip(edge, 0, min(limit, 8.8 * scale))
        return up, min(lo, max(0, shape.gap - up - 0.6))

    def _illuminate(
        self,
        raw: np.ndarray,
        learned: np.ndarray,
        tongue: np.ndarray,
        shape: Opening,
        labial: float,
    ) -> np.ndarray:
        """Light the upper cutting edge on F/V without brightening the tongue."""
        lit = super()._illuminate(raw, learned, tongue, shape, labial)
        enamel = ramp((learned[:, :, 1] - 68) / 74) * (1 - tongue[:, :, 0])
        crown = ramp((0.86 * shape.gap - shape.depth) / 1.1)
        # A lower lip touching the incisors hides most of the arch. Retain
        # the thin visible strip even when the neural face predicts shadow.
        show = enamel * crown * ramp(labial) * ramp((shape.gap - 1.65) / 1.2)
        lit += 0.58 * show[:, :, None] * (learned - lit)
        # Reduce highlights before the restoration and final sharpening passes.
        excess = np.maximum(0, lit[:, :, 1] - 146)
        return lit - (0.34 * excess * enamel)[:, :, None]

    def apply(self, im: np.ndarray, contact: Cue = (0.0, 0.0, 0.0)) -> np.ndarray:
        """Apply temporal filtering only outside the current oral cavity."""
        p = self.mesh3d(im)
        if p is None:
            self.reset_tracking()
            return im
        p = seal(p)
        shape = opening(p[:, :2])
        if shape is None:
            self.reset_tracking()
            return im
        # Share the same measured contours across the dental and lip passes.
        self.render(im, p[:, :2], contact, shape=shape)
        self.restoration.apply(im)
        if self.surface is not None:
            self.surface.apply(im, p, shape=shape)
        x, y = shape.cx, shape.cy
        self.lips.apply(im[y - 26 : y + 28, x - 50 : x + 50], p, shape)
        return im
