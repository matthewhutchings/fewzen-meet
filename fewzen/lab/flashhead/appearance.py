"""Render the trained oral surfaces behind the animated inner lip contour."""

from pathlib import Path

import cv2
import numpy as np
from oral import LipTracker, lab, ramp

from flashhead.articulation import articulate, shape_contacts
from flashhead.finish import CLOSED, DX, DY, Cue, Opening, opening, tongue_tip

MATERIALS = lab / "mouth-model" / "materials.npz"


MIN_CONTACT = 0.08


class LearnedMouth(LipTracker):
    """Use the same appearance for all three portraits and both motion engines."""

    def __init__(
        self, path: Path = MATERIALS, *, pro: bool = False, adaptive: bool = False
    ) -> None:
        """Load the local materials once, without a training runtime."""
        super().__init__()
        self.pro = pro
        self.adaptive = adaptive
        self.anchor = None
        with np.load(path, allow_pickle=False) as model:
            self.poses = model["poses"]
            self.exposure = model["exposure"]
            self.arches = []
            for key in ("upper", "lower"):
                texture = model[key][0]
                # Filter premultiplied colours before subpixel sampling. Only the
                # visible parts of each surface were supervised by the stills.
                texture[:, :, :3] *= 255 * texture[:, :, 3:]
                self.arches.append(cv2.GaussianBlur(texture, (9, 9), 1.40))
            self.tissue = np.stack(
                [
                    cv2.GaussianBlur(frame[:, :, :3] * 255, (11, 7), 2.3)
                    for frame in model["tissue"]
                ]
            )

    def motion(
        self, source: np.ndarray, poses: np.ndarray, audio: np.ndarray, phones: list
    ) -> tuple[np.ndarray, np.ndarray]:
        """Use the same scheduled contacts for the 3D driver and mouth interior."""
        poses, cues = super().motion(source, poses, audio, phones)
        if self.adaptive and phones:
            cues = shape_contacts(cues)
            poses = articulate(source, poses, phones, cues)
        return poses, cues

    def predict(
        self, gap: float, width: float, curve: float, size: float
    ) -> np.ndarray:
        """Predict visible crown heights from opening, width and smile curvature."""
        query = np.array([gap / 22, width / 53, curve / 16], "f") / size
        kernel = np.exp(-0.5 * ((self.poses - query) ** 2).sum(1))
        return np.maximum(0, kernel @ self.exposure) * size

    def arch(
        self, layer: int, u: np.ndarray, v: np.ndarray, yaw: float, pitch: float
    ) -> np.ndarray:
        """Project a fixed-radius dental arch with the current head orientation."""
        # Invert the yaw of the curved row to sample its frontal material.
        radius = 104 if layer == 0 else 92
        offset = radius - np.sqrt(np.maximum(1, radius * radius - u * u))
        lateral = u - offset * yaw
        apparent = v + offset * pitch
        arc = lateral * lateral * (0.00235 if layer == 0 else 0.00245)
        into = -(apparent + arc) if layer == 0 else apparent + arc
        limits = (80, 21) if layer == 0 else (59, 12)
        patch = cv2.remap(
            self.arches[layer],
            (180 + 2 * lateral).astype("f"),
            (16 + 2 * np.clip(into, -5, limits[1])).astype("f"),
            cv2.INTER_LINEAR,
        )
        fade = ramp((limits[0] - abs(lateral)) / 13) * ramp((into + 5) / 3)
        patch *= fade[:, :, None]
        return patch

    def apply(self, im: np.ndarray, contact: Cue = (0.0, 0.0, 0.0)) -> np.ndarray:
        """Drive the material with a tracked head, moving jaw and sound cues."""
        p = self.mesh(im)
        if p is not None:
            self.render(im, p, contact)
        return im

    def _track_head(self, p: np.ndarray, scale: float) -> np.ndarray:
        eyes = (p[33] + p[263]) * 0.5
        roll = (p[263, 1] - p[33, 1]) / (98 * scale)
        yaw = np.clip(
            (p[1, 0] - eyes[0] + roll * (p[1, 1] - eyes[1])) / (45 * scale), -0.32, 0.32
        )
        pitch = np.clip((p[2, 1] - eyes[1]) / (98 * scale) - 0.51, -0.12, 0.12)
        # Upper teeth belong to the skull. Filter only small tracker noise,
        # following true head movement without a multi-frame delay.
        anchor = np.array(
            [
                0.75 * p[2, 0] + 0.25 * p[13, 0],
                p[2, 1] + 26.8 * scale,
                scale,
                roll,
                yaw,
                pitch,
            ],
            "f",
        )
        if self.anchor is not None:
            delta = np.array([0.7, 0.6, 0.012, 0.012, 0.025, 0.018], "f")
            anchor += 0.56 * np.clip(self.anchor - anchor, -delta, delta)
        self.anchor = anchor
        return anchor

    def _exposure(
        self,
        shape: Opening,
        p: np.ndarray,
        raw: np.ndarray,
        anchor: np.ndarray,
        contact: Cue,
    ) -> tuple[float, float]:
        """Blend fitted crown heights with any teeth already visible in Pro."""
        cx, cy, gap, width, _, depth, distance = shape
        ay, scale = anchor[1:3]
        size = 0.301 * scale
        left, right = p[78], p[308]
        center = (p[13] + p[14]) * 0.5
        curve = p[13, 1] - (left[1] + right[1]) * 0.5
        up, lo = self.predict(gap, width, curve, size)
        dental, labial, _ = contact
        incisor = ay - p[13, 1]
        up = 0.52 * up + 0.48 * np.clip(incisor, 0, 8 * scale)
        if self.pro:
            # Preserve the original performance, including shielded teeth in
            # rounded vowels. The opacity comes from tracked jaw geometry.
            _, g, r = cv2.split(raw)
            xx, yy = DX + cx, DY + cy
            tooth = ramp((g - 71) / 68) * ramp((63 - r + g) / 30) * (distance > 0)
            mid = abs(xx[0] - center[0]) < 0.12 * width
            profile = tooth[:, mid].mean(axis=1)
            above = np.maximum.accumulate(profile)
            below = np.maximum.accumulate(profile[::-1])[::-1]
            valley = np.minimum(above, below) - profile
            split = np.argmax(valley)
            visible = ramp((valley[split] - 0.13) / 0.5)
            # Detect the dark space between rows. A fixed split can put the
            # bottom teeth on the top jaw when the lower lip pulls down.
            bound = np.clip(up, 1, min(8 * scale, gap * 0.74))
            bound += visible * (yy[split, 0] - p[13, 1] - bound)
            top_share = ramp((bound + 0.8 - depth[:, mid]) / 1.6)
            observed = np.median((tooth[:, mid] * top_share).sum(0))
            low = np.median((tooth[:, mid] * (1 - top_share)).sum(0))
            up = 0.27 * up + 0.73 * (observed + 0.64 * ramp(observed / 2))
            lo = 0.38 * lo + 0.62 * np.clip(low + 1.1 * ramp(low / 1.5), 0, 6.5 * scale)
        else:
            lo = 1.14 * lo + 0.64 * ramp((gap - 6) / 5)
        up = np.clip(up + 0.8 * labial - 0.34 * dental, 0, min(0.87 * gap, 8.8 * scale))
        lo = np.clip(
            lo * (1 - 0.75 * labial - 0.22 * dental), 0, max(gap - up - 0.6, 0)
        )
        if self.adaptive:
            # Let the tongue advance between the rows instead of collapsing
            # it into a black seam when the gap is narrow.
            up -= ramp(dental) * max(0, up - 0.53 * gap)
            lo *= 1 - 0.6 * ramp(dental)
        return up, lo

    def render(
        self,
        im: np.ndarray,
        p: np.ndarray,
        contact: Cue = (0.0, 0.0, 0.0),
        *,
        shape: Opening | None = None,
    ) -> None:
        """Respect the lip mask and the two independently moving dental arches."""
        if shape is None:
            shape = opening(p)
        if shape is None:
            self.anchor = None
            return
        cx, cy, gap, width, scale, _, distance = shape
        anchor = self._track_head(p, scale)
        if gap <= CLOSED:
            return
        ax, _, scale, roll, yaw, pitch = anchor
        size = 0.301 * scale
        yy = DY + cy
        xx = DX + cx
        alpha = ramp(distance / 1.05) * ramp((gap - CLOSED) / 1.9)
        roi = im[cy - 26 : cy + 28, cx - 50 : cx + 50]
        raw = roi.astype("f")
        dental, labial, raised = contact
        up, lo = self._exposure(shape, p, raw, anchor, contact)
        up_y = p[13, 1] + up
        low_y = p[14, 1] - lo
        # A small lateral jaw movement is independent of the upper arch.
        jaw_x = ax + 0.6 * (p[14, 0] - ax)
        u = xx - ax
        row1 = self.arch(0, u / size, (yy - up_y - roll * u) / size, yaw, pitch)
        row2 = self.arch(
            1,
            (xx - jaw_x) / size,
            (yy - low_y - roll * (xx - jaw_x)) / size,
            yaw,
            pitch,
        )

        # Interpolate the conditional soft tissue field using the amount of
        # free space between the arches. Light falls off toward the corners.
        free = low_y - up_y
        level = float(np.clip(free / (54 * size) * 8, 0, 8))
        i = int(level)
        tissue = cv2.addWeighted(
            self.tissue[i], 1 - (level - i), self.tissue[min(i + 1, 8)], level - i, 0
        )
        tx = 180 + 2 * u / size
        ty = 96 * np.clip(
            (yy - up_y - roll * u) / max(free, 1) + 0.18 * raised, 0.05, 0.97
        )
        inside = cv2.remap(
            tissue,
            tx.astype("f"),
            ty.astype("f"),
            cv2.INTER_LINEAR,
            borderMode=cv2.BORDER_REPLICATE,
        )
        tip, confidence, _ = tongue_tip(u, shape, up, scale, contact)
        # Advance the tip for dental sounds. Keep it behind the upper teeth.
        strength = (confidence * ramp((dental + raised - 0.08) / 0.55))[:, :, None]
        if dental + raised > MIN_CONTACT:
            material = cv2.remap(
                self.tissue[-1],
                tx.astype("f"),
                np.clip(30 + ty * 0.68, 35, 90).astype("f"),
                cv2.INTER_LINEAR,
            )
            tip = 0.58 * tip + 0.42 * material
            if self.adaptive:
                tip += ramp(dental) * np.array([9, 7, 30], "f")
                strength = np.minimum(1, strength * (1 + 0.25 * dental))
        dark = ramp((width / scale - 28) / 25)
        light = (0.45 + 0.55 * dark) * (0.84 + 0.16 * ramp(distance / 2.7))
        light *= 1 - 0.24 * ramp((abs(u) / width - 0.20) / 0.28)
        lower_alpha = row2[:, :, 3:] * (1 - 0.35 * labial)
        inside = inside * (1 - lower_alpha) + row2[:, :, :3] * (1.055 - 0.37 * labial)
        inside += (tip - inside) * strength
        inside = inside * (1 - row1[:, :, 3:]) + row1[:, :, :3] * 1.065
        inside *= light[:, :, None]
        if self.adaptive:
            inside = self._illuminate(raw, inside, strength, shape, labial)
        amount = alpha[:, :, None] * (0.88 if self.pro else 0.96)
        roi[:] = np.clip(raw + (inside - raw) * amount + 0.5, 0, 255).astype("uint8")

    def _illuminate(
        self,
        raw: np.ndarray,
        learned: np.ndarray,
        tongue: np.ndarray,
        shape: Opening,
        labial: float,
    ) -> np.ndarray:
        """Keep the driver's moving shadows and bring in measured enamel detail."""
        # Raw light and chroma distinguish exposed enamel from shaded tongue
        # and lips even during rounded speech. A smooth key prevents flicker.
        _, g, r = cv2.split(raw)
        native = ramp((g - 44) / 86) * ramp((73 - r + g) / 38)
        visible = cv2.GaussianBlur(native, (5, 5), 1.05)
        enamel = ramp((learned[:, :, 1] - 57) / 86)
        # Blend the fitted high-frequency texture where the two surfaces
        # agree. Avoid introducing a second edge across a deep shadow.
        weight = 0.21 + 0.5 * visible
        weight *= 1 - 0.62 * abs(enamel - native)
        if self.pro:
            weight *= 0.48
        weight *= 0.46 + 0.54 * ramp((shape.gap - 2) / 4)
        if not self.pro:
            # A thin sliver of the upper row is visible against the lower
            # lip during an F or V. Do not light a completely dark cavity.
            contact = ramp(labial) * ramp((g - 29) / 53) * enamel
            weight += (0.82 - weight) * contact
        weight = np.maximum(weight[:, :, None], 0.96 * tongue)
        detail = learned - cv2.GaussianBlur(learned, (9, 5), 1.6, sigmaY=0.7)
        ridge = (0.52 * visible * enamel)[:, :, None]
        if self.pro:
            ridge *= 0.23
        return raw + weight * (learned - raw) + ridge * detail
