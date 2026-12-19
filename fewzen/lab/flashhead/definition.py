"""Restore registered portrait texture at the final film pixel scale."""

import cv2
import numpy as np
from oral import LipTracker, UPPER, LOWER, lab, ramp
from flashhead.lips import ROOT, TOP, BOTTOM, along, arclength, SCALE, OFFSET


class Definition:
    def __init__(self, name):
        from widescreen import sets

        self.tracker = LipTracker()
        _, file, top = next(item for item in sets if item[0] == name)
        self.ref = self.tracker.mesh3d(
            cv2.imread(str(lab / f"{name}-source.png"))[:512, 256:768]
        )
        photo = cv2.imread(str(ROOT / file), cv2.IMREAD_GRAYSCALE)
        if self.ref is None or photo is None or photo.shape != (1402, 1122):
            raise ValueError("Expected the registered high-resolution portrait")
        source = photo[top : top + 1122].astype("f")
        self.texture = source - cv2.GaussianBlur(source, (0, 0), 1.24)
        self.ref[:, 0] = (self.ref[:, 0] + 0.5) * SCALE - 0.5
        self.ref[:, 1] = (self.ref[:, 1] + OFFSET + 0.5) * SCALE - 0.5
        self.ref[:, 2] *= SCALE

    def strip(self, p, x, y, inner, outer, sign):
        lip, edge = p[inner], p[outer]
        mid = (lip + edge) * 0.5
        if np.any(np.diff(mid[:, 0]) <= 0):
            return np.zeros_like(y + x)
        depth = (y - along(x, lip)) * sign
        height = (along(x, edge) - along(x, lip)) * sign
        # Follow the surface between corners in 3D. Treat both lips as
        # separate surfaces and leave enamel and the closed seam untouched.
        u = np.interp(x, mid[:, 0], arclength(mid))
        a, b = self.ref[inner], self.ref[outer]
        middle = (a + b) * 0.5
        tx = np.interp(u, arclength(middle), middle[:, 0]).astype("f")
        seam = along(tx, a)
        h = (along(tx, b) - seam) * sign
        ty = seam + sign * (
            np.minimum(depth / np.maximum(height, 3), 1) * h
            + np.maximum(depth - height, 0) * 1.26
        )
        fine = cv2.remap(
            self.texture, np.broadcast_to(tx, ty.shape), ty, cv2.INTER_CUBIC
        )
        mask = ramp((depth - 0.8) / 2.5) * ramp((abs(ty - seam) - 2.2) / 3.2)
        mask *= ramp((height - 1) / 4) * ramp((0.99 - abs(u)) / 0.18)
        mask *= ramp((height + 14 - depth) / 12)
        return mask * np.clip(fine, -9, 9)

    def apply(self, frame, tight=False):
        scale = (1296 if tight else 1080) / 700
        offset = np.array([960 - 256 * scale, -5 * scale - (28 if tight else 0)], "f")
        transform = np.array([[scale, 0, offset[0]], [0, scale, offset[1]]], "f")
        face = cv2.warpAffine(
            frame, transform, (512, 512), flags=cv2.INTER_LINEAR | cv2.WARP_INVERSE_MAP
        )
        p = self.tracker.mesh3d(face)
        if p is None:
            return frame
        p *= scale
        p[:, :2] += offset
        cx, cy = np.rint((p[13, :2] + p[14, :2]) * 0.5).astype(int)
        w = p[291, 0] - p[61, 0]
        if not (60 < w < 185 and 800 < cx < 1120 and 325 < cy < 680):
            return frame
        patch = frame[cy - 72 : cy + 72, cx - 116 : cx + 116]
        y, x = np.ogrid[cy - 72 : cy + 72, cx - 116 : cx + 116]
        x = x.ravel().astype("f")
        y = y.astype("f")
        mask = ramp((x - p[61, 0] + 18) / 20) * ramp((p[291, 0] + 18 - x) / 20)
        mask = (
            mask
            * ramp((y - along(x, p[TOP]) + 16) / 17)
            * ramp((along(x, p[BOTTOM]) + 16 - y) / 17)
        )
        gray = cv2.cvtColor(patch, cv2.COLOR_BGR2GRAY).astype("f")
        # Bounded restoration in luminance. Restrict bright/dark halos
        # around the incisor edge, with no borrowing from adjacent frames.
        delta = gray - cv2.GaussianBlur(gray, (0, 0), 1.12)
        boost = np.clip(1.06 * delta, -10, 10)
        lo = cv2.erode(gray, None) - 2
        hi = cv2.dilate(gray, None) + 2
        change = mask * (np.clip(gray + boost, lo, hi) - gray)
        for inner, outer, sign in ((UPPER, TOP, -1), (LOWER, BOTTOM, 1)):
            change += 0.80 * self.strip(p, x, y, inner, outer, sign)
        patch[:] = np.clip(patch + change[:, :, None] + 0.5, 0, 255).astype("uint8")
        return frame
