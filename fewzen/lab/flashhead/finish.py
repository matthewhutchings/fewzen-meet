"""Preserve FlashHead's tooth contours and shade visible tongue contacts."""

from typing import NamedTuple

import cv2
import numpy as np
from oral import LOWER, UPPER, ramp

# Local coordinates in the 512 x 512 registered face, in display pixels.
DY, DX = np.mgrid[-26:28, -50:50].astype(np.float32)


# Bounds for the registered 512 px face, including a conservative lip closure.
X_MIN, X_MAX = 165, 345
Y_MIN, Y_MAX = 220, 380
MIN_SCALE, MAX_SCALE = 0.76, 1.3
MIN_WIDTH, MAX_WIDTH = 25, 89
CLOSED, MAX_GAP = 1.6, 38
Cue = tuple[float, float, float] | np.ndarray


class Opening(NamedTuple):
    """Locations in the tracked crop, with vertical distances in pixels."""

    cx: int
    cy: int
    gap: float
    width: float
    scale: float
    depth: np.ndarray
    distance: np.ndarray


def opening(points: np.ndarray | None) -> Opening | None:
    """Reject unreliable tracking before measuring either lip contour."""
    if points is None or not np.isfinite(points).all():
        return None
    left, right = points[78], points[308]
    width = right[0] - left[0]
    gap = points[14, 1] - points[13, 1]
    scale = np.linalg.norm(points[33] - points[263]) / 98
    center = (points[13] + points[14]) * 0.5
    cx, cy = np.rint(center).astype(int)
    if not (
        MIN_WIDTH < width < MAX_WIDTH
        and X_MIN < cx < X_MAX
        and Y_MIN < cy < Y_MAX
        and MIN_SCALE < scale < MAX_SCALE
        and 0 <= gap < MAX_GAP
    ):
        return None
    top, bottom = points[UPPER], points[LOWER]
    if np.any(np.diff(top[:, 0]) < 0) or np.any(np.diff(bottom[:, 0]) < 0):
        return None
    x = DX[0] + cx
    depth = DY + cy - np.interp(x, top[:, 0], top[:, 1]).astype("f")
    clearance = np.interp(x, bottom[:, 0], bottom[:, 1]).astype("f") - DY - cy
    distance = np.minimum(depth, clearance)
    return Opening(cx, cy, gap, width, scale, depth, distance)


def tongue_tip(
    u: np.ndarray, shape: Opening, edge: float, scale: float, cue: Cue
) -> tuple[np.ndarray, np.ndarray, float]:
    """Project an arched tongue surface from behind the incisors.

    The lower jaw determines its resting depth. For a dental contact the tip
    rises just under the upper row, briefly occluding the lower teeth.
    """
    width, gap, depth = shape.width, shape.gap, shape.depth
    dental, labial, raised = cue
    advance = ramp((dental - 0.07) / 0.88)
    contact = np.minimum(edge + 0.1 * scale, gap * 0.64)
    rest = (gap + edge) * 0.5 - 1.6 * scale * raised
    top = (1 - advance) * rest + advance * contact
    rx = (0.24 + 0.025 * advance) * width
    ry = np.clip((gap - edge) * 0.65 + 1.5 * scale, 2, 7 * scale)
    # Ellipsoid normals and subpixel coverage along the leading edge.
    x = (u - 0.5 * scale) / rx
    crease = np.exp(-((x / 0.155) ** 2))
    y = (depth - top - 0.25 * crease) / ry - 1
    z2 = 1 - x * x - y * y
    z = np.sqrt(np.maximum(0, z2))
    alpha = ramp(0.5 + z2 * ry * 0.44)
    # Darker laterally and toward the throat. The small catchlight follows
    # the surface as it rises, avoiding screen-space shimmer.
    diffuse = np.clip(0.83 * z - 0.54 * y - 0.12 * x, 0, 1)
    spec = np.exp(-(((y + 0.64) / 0.21) ** 2) - ((x - 0.26) / 0.42) ** 2)
    light = diffuse * (1 - 0.13 * crease)
    light *= 0.73 + 0.27 * advance
    light += 0.028 * z * np.sin(38 * x + 4 * y) * np.cos(12 * y)
    bgr = np.array([22, 16, 46], "f") + light[..., None] * np.array([58, 58, 115], "f")
    bgr += (advance * spec * 23)[..., None]
    # Keep ordinary vowels subtle, and retract on F and V.
    opacity = 0.35 * ramp((gap - edge - 2) / 4) + 0.18 * raised
    opacity += (0.95 - opacity) * advance
    return bgr, alpha * opacity * (1 - labial), advance


def refine(face: np.ndarray, points: np.ndarray | None, cue: Cue = (0, 0, 0)) -> None:
    """Adjust a BGR face in place. Return unchanged on unreliable tracking."""
    shape = opening(points)
    if shape is None or shape.gap <= CLOSED:
        return
    cx, cy, gap, width, scale, depth, distance = shape
    roi = face[cy - 26 : cy + 28, cx - 50 : cx + 50]
    x = DX[0] + cx
    center = (points[13] + points[14]) * 0.5
    aperture = ramp(distance / 0.88) * ramp((gap - 1.6) / 1.65)
    u = DX + cx - center[0]
    image = roi.astype("f")
    b, g, r = cv2.split(image)
    # Soft chroma key for enamel, retaining the original boundaries, shadows,
    # asymmetry and textures. Cyan spill can also appear in its deep shadows.
    enamel = ramp((g - 65) / 62) * ramp((63 - (r - g)) / 33)
    cool = ramp((g - r + 9) / 12)
    mid = np.abs(x - center[0]) < 0.13 * width
    upper = enamel * (distance >= 0) * ramp((8.7 * scale - depth) / 2)
    edge = np.clip(np.median(upper[:, mid].sum(axis=0)), 0.17 * gap, 0.81 * gap)
    lum = 0.23 * r + 0.66 * g + 0.11 * b
    # Compress bright highlights and add contact shadows toward lips and corners.
    shade = 1 - 0.12 * (u / (0.5 * width)) ** 2 - 0.072 * (1 - ramp(distance / 3))
    # The bottom row can come out as a solid white strip. Modulate only
    # existing enamel below the bite, anchored to the jaw, with subtle shade
    # between the smaller lower incisors. No new white pixels in dark gaps.
    lower = ramp((depth - edge - 0.8) / 2.2) * ramp((gap - 7 * scale) / 4)
    jaw_x = (DX + cx - points[14, 0]) / scale + 0.65
    arc = jaw_x * (1 + 0.00046 * jaw_x**2)
    seam = np.exp(-((np.sin(arc * np.pi / 6.25) / 0.37) ** 2))
    shade -= lower * (0.07 + 0.116 * seam)
    value = (lum - 0.16 * np.maximum(0, lum - 136)) * shade
    ivory = value[..., None] + np.array([-16, -1, 17], "f")
    mask = np.maximum(enamel * (0.77 + 0.23 * cool), cool * ramp((g - 20) / 48))
    fixed = image + (ivory - image) * mask[..., None]

    tip, alpha, forward = tongue_tip(u, shape, edge, scale, cue)
    # The lower arch can be obscured only for dental sounds. Always respect
    # the measured upper crowns, including any gaps between the incisors.
    front = forward * ramp((depth - edge + 0.55) / 1.35)
    alpha *= 1 - enamel * (1 - front)
    fixed += (tip - fixed) * alpha[..., None]
    roi[:] = np.rint(image + (fixed - image) * aperture[..., None]).clip(0, 255)
