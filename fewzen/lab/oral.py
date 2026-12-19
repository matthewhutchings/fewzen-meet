"""A small occluded oral cavity rig for registered 512 px portraits.

The original portraits have closed lips. Use one synthetic set of enamel arches
for all three. Track the upper arch on the midface and articulate the lower
arch with the jaw. Leave every pixel outside the inner lip contour alone.
"""

from pathlib import Path
from collections import deque
from concurrent.futures import ThreadPoolExecutor
import zipfile
import json
import cv2
import numpy as np
from ai_edge_litert.interpreter import Interpreter

lab = Path(__file__).resolve().parents[2] / ".fewzen-avatar/lab"
UPPER = [78, 191, 80, 81, 82, 13, 312, 311, 310, 415, 308]
LOWER = [78, 95, 88, 178, 87, 14, 317, 402, 318, 324, 308]
FPS = 25
CONTACT_LEAD = 2.15


def ramp(x):
    x = np.clip(x, 0, 1)
    return x * x * (3 - 2 * x)


def enamel(upper):
    """Rasterise curved crowns in arch coordinates at 4x pixel density."""
    v, u = np.mgrid[-16:5:0.25, -42:42:0.25].astype("f")
    rgba = np.zeros((*u.shape, 4), "f")
    for side in (-1, 1):
        a = 0.08
        widths = (
            [9.15, 7.3, 5.4, 3.6, 2.5, 1.7]
            if upper
            else [5.9, 6.25, 5.7, 4.5, 3.6, 2.5]
        )
        for i, width in enumerate(widths):
            local = (u * side - a) / width
            x = local * 2 - 1
            angle = 0.08 * side * (i % 3 - 1)
            edge = (
                [0, 0.68, 0.24, 0.26, 0.1, 0.05]
                if upper
                else [0, 0.28, 0.33, 0.15, 0.28, 0.35]
            )[i]
            y = v + edge + angle * x + 0.0022 * u**2
            depth = 11 if upper else 9
            # The exposed corners recede into a softly rounded cutting edge.
            corner = np.maximum(abs(x) - 0.59, 0) ** 2 * (5.7 if i == 2 else 3.4)
            shape = 1 - abs(x + 0.01 * y * side) - 0.008 * (y + 4) ** 2
            mask = (
                ramp((shape + 0.13) * 5)
                * ramp((0.27 - y - corner) * 2.2)
                * ramp((y + depth) * 0.8)
            )
            nz = np.sqrt(np.clip(1 - 0.45 * x * x, 0, 1))
            light = (0.54 + 0.46 * nz) * np.exp(-0.00094 * u * u)
            light *= (
                1
                - 0.13 * np.clip(-(y + 4) / 6, 0, 1)
                - 0.06 * np.exp(-(((y + 0.3) / 0.6) ** 2))
            )
            light += 0.064 * np.exp(-(((x + 0.18) / 0.27) ** 2) - ((y + 4) / 1.6) ** 2)
            light *= 0.97 + 0.013 * np.sin(12 * local + side) + 0.01 * side
            colour = np.array([184, 207, 222] if upper else [142, 166, 185], "f")
            rgba[:, :, :3] += colour * light[:, :, None] * mask[:, :, None]
            rgba[:, :, 3] += mask
            a += width
    rgba /= np.maximum(1, rgba[:, :, 3:])
    return cv2.GaussianBlur(rgba, (7, 7), 1.65)


def tongue():
    """Surface of the tongue, with a shallow central groove and a soft tip."""
    v, u = np.mgrid[-4:22:0.25, -36:36:0.25].astype("f")
    y = v - 0.010 * u * u - 0.7 * np.exp(-((u / 3) ** 2))
    opacity = ramp((y + 0.4) / 1.4) * ramp((22 - abs(u)) * 0.25)
    shade = np.exp(-(((y - 2.3) / 7) ** 2) - (u / 19) ** 2)
    shade *= 1 - 0.11 * np.exp(-((u / 2.3) ** 2))
    shade += 0.095 * np.exp(-(((y - 1.3) / 0.7) ** 2)) * (np.cos(0.81 * u) + 1) * 0.5
    shade += np.random.default_rng(17).normal(0, 0.028, shade.shape)
    rgb = shade[:, :, None] * np.array([59, 54, 124], "f") + [21, 17, 41]
    return cv2.GaussianBlur(
        np.dstack([rgb * opacity[:, :, None], opacity]).astype("f"), (5, 5), 1.25
    )


def build():
    target = lab / "oral-v1.npz"
    np.savez_compressed(
        target, upper=enamel(True), lower=enamel(False), tongue=tongue()
    )
    return target


def contacts(pcm, phones):
    """Snap predicted fricatives to the actual burst of high frequency energy."""
    n = (len(pcm) + 639) // 640
    a = np.pad(pcm, (0, n * 640 - len(pcm))).reshape(-1, 640)
    spec = abs(np.fft.rfft(a * np.hanning(640))) ** 2
    noise = spec[:, 130:].sum(1) / (spec.sum(1) + 0.001)
    t = np.arange(n)
    result = np.zeros((n, 3), "f")
    previous = 0
    for symbol, end in phones:
        start = previous
        previous = end
        if symbol not in ("θ", "ð", "l", "n", "d", "t", "f", "v"):
            continue
        middle = (start + end) / 2 * FPS - CONTACT_LEAD
        if symbol in ("θ", "f", "v", "ð"):
            weight = noise * np.exp(-0.5 * ((t - middle) / 1.2) ** 2)
            if weight.max() > 0.07:
                middle += np.clip(weight.argmax() - middle, -1.4, 1.4) * 0.7
        idx = 0 if symbol in ("θ", "ð") else 1 if symbol in ("f", "v") else 2
        strength = 1 if idx < 2 or symbol == "l" else 0.47
        width = np.clip((end - start) * 10 + 0.46, 0.82, 1.43)
        result[:, idx] = np.maximum(
            result[:, idx], strength * np.exp(-0.5 * ((t - middle) / width) ** 2)
        )
    return result


def speech_cues(path):
    if path.resolve().parent != (lab / "samples").resolve():
        return []
    cues = path.with_suffix(".phones.json")
    if cues.is_file():
        return json.loads(cues.read_text())
    name, _, line = path.stem.rpartition("-")
    if line in ("0", "1", "2"):
        for entry in json.loads((lab / "results.json").read_text())["results"]:
            if entry["key"] == name:
                return entry["trials"][int(line)]["phones"]
    return []


class LipTracker:
    def __init__(self):
        with zipfile.ZipFile(lab / "face.task") as z:
            self.tracker = Interpreter(
                model_content=z.read("face_landmarks_detector.tflite"), num_threads=2
            )
        self.tracker.allocate_tensors()

    def motion(self, source, poses, audio, phones):
        """Calculate shared timings for the neural motion and the oral surfaces."""
        return poses, contacts(audio, phones)

    def reset_tracking(self):
        """Forget the previous utterance before the worker handles a new one."""
        self.anchor = None

    def frames(self, frames, audio, phones, *, cues=None):
        """Process the preceding batch on CPU while Metal warps the next one."""
        if cues is None:
            cues = contacts(audio, phones)
        self.reset_tracking()
        pending = deque()
        with ThreadPoolExecutor(max_workers=1) as pool:
            for i, frame in enumerate(frames):
                # The decoder reuses its shared buffers after each group.
                pending.append(pool.submit(self.apply, frame.copy(), cues[i]))
                if len(pending) > 4:
                    yield pending.popleft().result()
            while pending:
                yield pending.popleft().result()

    def mesh(self, im):
        points = self.mesh3d(im)
        return None if points is None else points[:, :2]

    def mesh3d(self, im):
        """Retain relative depth for surface tracking, in the crop's pixel units."""
        face = cv2.resize(
            im[84:404, 96:416, ::-1], (256, 256), interpolation=cv2.INTER_AREA
        )
        self.tracker.set_tensor(0, face[None].astype("f") / 255)
        self.tracker.invoke()
        if self.tracker.get_tensor(472).item() < 1:
            return None
        return self.tracker.get_tensor(473).reshape(-1, 3) * 1.25 + np.array(
            [96, 84, 0], "f"
        )


class Mouth(LipTracker):
    def __init__(self):
        super().__init__()
        path = lab / "oral-v1.npz"
        with np.load(path if path.exists() else build()) as maps:
            self.upper, self.lower, self.tip = [
                maps[k] for k in ("upper", "lower", "tongue")
            ]
        self.yy, self.xx = np.mgrid[-26:28, -50:50].astype("f")
        self.anchor = None

    def apply(self, im, contact=(0, 0, 0)):
        p = self.mesh(im)
        if p is None:
            return im
        left, right = p[78], p[308]
        width = right[0] - left[0]
        gap = p[14, 1] - p[13, 1]
        center = (p[13] + p[14]) * 0.5
        cx, cy = np.rint(center).astype(int)
        if not (25 < width < 89 and 165 < cx < 345 and 220 < cy < 380):
            return im
        scale = np.linalg.norm(p[33] - p[263]) / 98
        if not 0.76 < scale < 1.3:
            return im
        # Anchor the upper incisors to the base of the nose. The tongue and
        # lower arch can only enter the image through the tracked opening.
        anchor = np.array(
            [
                p[2, 0] * 0.64 + p[13, 0] * 0.36,
                p[2, 1] + 26.8 * scale,
                scale,
                (p[263, 1] - p[33, 1]) / (98 * scale),
            ]
        )
        if self.anchor is not None:
            anchor += (
                np.clip(
                    self.anchor - anchor,
                    [-0.48, -0.42, -0.009, -0.009],
                    [0.48, 0.42, 0.009, 0.009],
                )
                * 0.56
            )
        self.anchor = anchor
        if gap < 1.6:
            return im
        th, labial, alveolar = contact
        sx = self.xx + cx
        sy = self.yy + cy

        def arc(idx):
            pts = p[idx]
            return np.interp(sx[0], pts[:, 0], pts[:, 1]).astype("f")

        top, bottom = arc(UPPER), arc(LOWER)
        opening = np.minimum(sy - top, bottom - sy)
        alpha = ramp((opening - 0.05) / 1.55) * ramp((gap - 1.6) / 2.1)
        x0, y0, s, slope = anchor
        u = (sx - x0) / s
        v = (sy - y0) / s - u * slope
        w = width / s
        dark = ramp((w - 28) / 26)
        deep = np.exp(-0.001 * u * u)
        # Source lips shade the enamel more on rounded sounds.
        light = (0.32 + 0.68 * dark) * (0.65 + 0.35 * ramp(opening / 4))
        base = np.broadcast_to(np.array([19, 14, 37], "f"), (*u.shape, 3)).copy()
        base += deep[:, :, None] * np.array([6, 6, 11], "f")

        def layer(texture, tx, ty, light):
            rgba = cv2.remap(
                texture,
                tx.astype("f", copy=False),
                ty.astype("f", copy=False),
                cv2.INTER_LINEAR,
            )
            base[:] = base * (1 - rgba[:, :, 3:]) + rgba[:, :, :3] * light[:, :, None]

        aperture = gap / s
        bite = max(0.65, aperture * 0.62 - 4.5) + 1.6 * th
        tongue_top = bite * 0.4 + 0.28 - 3 * alveolar
        tongue_top += (-1.65 - tongue_top) * th
        layer(
            self.tip,
            144 + u * 4,
            16 + (v - tongue_top) * 4,
            (0.86 + 0.21 * th + 0.12 * alveolar) * (0.55 + 0.45 * dark) * deep,
        )
        layer(
            self.lower,
            168 + 4.28 * (u + 0.4),
            64 + 4 * (bite - v),
            light * (0.95 - 0.55 * th - 0.46 * labial),
        )
        layer(self.upper, 168 + 4.45 * u, 64 + 4 * (v - 0.8 * labial + 0.7 * th), light)
        # Keep the generated lip contour, including contact with the lower lip.
        mix = alpha[:, :, None] * (0.69 + 0.24 * th)
        roi = im[cy - 26 : cy + 28, cx - 50 : cx + 50]
        patch = roi * (1 - mix) + base * mix
        roi[:] = np.clip(patch + 0.5, 0, 255).astype("uint8")
        return im


if __name__ == "__main__":
    print(build())
