"""Project the portrait on a breathing upper body with a fixed room camera."""

import threading
import cv2
import numpy as np
from accelerate import cache, root, lab
from acting import ease
from torso import Garment, UpperBody
from widescreen import matte, sets


def displacement(x, y, controls):
    """Camera projection of the rib cage, shoulder girdle and neck.

    Coordinates are in the calibrated 512px face camera. The neck follows
    the spine. Only the torso expands and the clavicles lift independently.
    """
    lean, forward, breath, shrug = controls
    focal = 1320.0
    lateral = x - 256
    rib = np.sqrt(np.clip(1 - (lateral / 254) ** 2, 0, 1))
    collar = ease((y - 325) / 119)
    shoulder = ease((abs(lateral) - 66) / 146) * ease((y - 312) / 102)
    depth = (52 + 64 * rib) * collar + 56 * (1 - collar)
    # Unproject the reference samples, rotate about the lower spine and
    # project back with a perspective divide. Depth increases towards camera.
    factor = 1 - depth / focal
    u, v = lateral * factor, (y - 272) * factor - 375
    u *= 1 + 0.010 * breath * collar
    v -= 2.45 * breath + 1.64 * breath * shoulder
    v -= 5.8 * shrug * shoulder * np.sign(lateral)
    z = depth + 6.5 * breath * collar * rib
    # A small counter-rotation of the shoulders accompanies a sideways lean.
    yaw, pitch, roll = 0.037 * lean - 0.019 * shrug, -0.045 * forward, 0.024 * lean
    u, z = u * np.cos(yaw) + z * np.sin(yaw), z * np.cos(yaw) - u * np.sin(yaw)
    v, z = v * np.cos(pitch) - z * np.sin(pitch), v * np.sin(pitch) + z * np.cos(pitch)
    u, v = u * np.cos(roll) - v * np.sin(roll), v * np.cos(roll) + u * np.sin(roll)
    factor = focal / (focal - z)
    return u * factor - lateral, (v + 375) * factor - (y - 272)


def matte_model():
    import onnxruntime as ort
    from ampixa_talkinghead import onnx_runtime

    # The speech models and segmentation run in the same ORT process.
    onnx_runtime._ensure_global_pool()
    options = onnx_runtime._session_options()
    return ort.InferenceSession(
        str(cache / "models/modnet.onnx"), options, providers=["CPUExecutionProvider"]
    )


def background(index, size, room):
    if room:
        image = cv2.imread(str(room))
        if image is None:
            raise ValueError("Could not load room photograph")
    else:
        atlas = cv2.imread(str(root / "fewzen/avatar/rooms.png"))
        image = atlas[index * 384 + 3 : (index + 1) * 384 - 3]
        image = cv2.GaussianBlur(image, (0, 0), 1.1)
    h, w = image.shape[:2]
    scale = max(size[0] / w, size[1] / h)
    width, height = round(size[0] / scale), round(size[1] / scale)
    x, y = (w - width) // 2, (h - height) // 2
    return cv2.resize(
        image[y : y + height, x : x + width], size, interpolation=cv2.INTER_CUBIC
    )


class Bust:
    """Register the original textile, hair detail, matte and neural face once."""

    def __init__(self, name, height=1080, room=None, upper_body=False):
        index, (_, filename, top) = next(
            (i, s) for i, s in enumerate(sets) if s[0] == name
        )
        self.height = height
        self.width = height * 16 // 9
        study = room is None and upper_body and name == "relaxed"
        if str(room) == "original":
            room = None
        if study:
            room = root / "fewzen/avatar/study.png"
        self.room = background(index, (self.width, height), room)
        if study:
            # The virtual lens focuses on the speaker seated in front of the room.
            self.room = cv2.GaussianBlur(self.room, (0, 0), height / 285)
        field = 700 if upper_body else 524
        self.scale = height / field
        self.half = int((370 if upper_body else 325) * self.scale)
        self.region = slice(self.width // 2 - self.half, self.width // 2 + self.half)
        self.size = (self.half * 2, height)
        self.x = (
            (np.arange(-self.half, self.half, dtype="f") + 0.5) / self.scale + 255.5
        )[None, :]
        self.y = ((np.arange(height, dtype="f") + 0.5) / self.scale + 4.5)[:, None]
        # Evaluate the smooth 3D displacement on a coarse lattice. Interpolate
        # displacements, never the texture coordinates at the edges of the shot.
        nx, ny = (148, 140) if upper_body else (128, 106)
        self.u = (
            (np.arange(nx, dtype="f") + 0.5) / nx - 0.5
        ) * 2 * self.half / self.scale + 255.5
        self.v = ((np.arange(ny, dtype="f")[:, None] + 0.5) / ny) * field + 4.5
        self.skeleton = UpperBody(name, self.u, self.v) if upper_body else None
        self.photo = cv2.imread(str(root / filename))
        self.offset = top + 36 * 1122 / 512
        alpha = matte(
            matte_model(),
            cv2.resize(self.photo, (512, 640), interpolation=cv2.INTER_AREA),
        )
        self.alpha = cv2.GaussianBlur(alpha, (5, 5), 0.72)
        # A one-pixel inset on the shoulder seam excludes the original
        # bright backdrop. Refine the hair matte separately.
        self.textile = ease((cv2.erode(self.alpha, None) - 0.32) / 0.67)
        if upper_body:
            self.fabric = Garment(
                name, self.photo, self.textile, self.offset * 512 / 1122
            )
            # Account for the light wall baked into the outermost decoder
            # samples. Keep the transition softer in the hair than at the neck.
            inset = cv2.erode(
                self.alpha, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (5, 5))
            )
            amount = 0.60 + 0.30 * ease(
                (np.arange(640, dtype="f")[:, None] - self.offset * 512 / 1122 - 108)
                / 64
            )
            self.alpha = ease(
                (self.alpha + amount * (inset - self.alpha) - 0.08) / 0.89
            )
        gray = cv2.cvtColor(self.photo, cv2.COLOR_BGR2GRAY).astype("f")
        self.fine = np.clip(gray - cv2.GaussianBlur(gray, (0, 0), 1.84), -21, 21)
        if upper_body:
            # Apply the material mask in the portrait's coordinates so it moves
            # with the cheek, brow and chin. The eyelids and mouth must always
            # come from the current neural pose, including during full closure.
            xx = np.abs(
                (np.arange(gray.shape[1], dtype="f")[None, :] + 0.5) * 512 / 1122 - 256
            )
            yy = (
                (np.arange(len(gray), dtype="f")[:, None] - self.offset + 0.5)
                * 512
                / 1122
            )
            eyes = ease((yy - 196) / 10) * ease((250 - yy) / 13) * ease((82 - xx) / 14)
            lips = ease((yy - 264) / 14) * ease((339 - yy) / 15) * ease((65 - xx) / 11)
            hair = ease((169 - yy) / 42)
            self.fine *= (0.48 + 0.44 * hair) * (1 - eyes) * (1 - lips)
        reference = cv2.imread(str(lab / f"{name}-source.png"))[:512, 256:768]
        self.reference = cv2.cvtColor(reference, cv2.COLOR_BGR2GRAY)
        self.local = threading.local()
        self.edges = [(15, 7, 0.27), (26, 28, 0.46), (16, 11, 0.37)][index]

    def project(self, controls):
        if self.skeleton is not None:
            dx, dy = self.skeleton.inverse(controls)
            return self.x - cv2.resize(dx, self.size), self.y - cv2.resize(
                dy, self.size
            )
        # Invert the projection by fixed-point iteration in camera coordinates.
        dx, dy = displacement(self.u, self.v, controls)
        for _ in range(2):
            dx, dy = displacement(self.u - dx, self.v - dy, controls)
        return self.x - cv2.resize(dx.astype("f"), self.size), self.y - cv2.resize(
            dy.astype("f"), self.size
        )

    def garment(self, u, v):
        if self.skeleton is not None:
            return self.fabric.sample(u, v)
        # Continue the sleeve contours at the sides of the original narrow
        # photo. Sample inwards along the sleeve, maintaining the vertical UV.
        left, right, slope = self.edges
        q = np.minimum(u, 511 - u)
        e = np.where(u < 256, np.float32(left), np.float32(right)) - slope * (v - 450)
        blend = ease((v - 447) / 16)
        inset = np.maximum(0, 8 - e) * ease((98 - q) / (98 - np.minimum(40, e)))
        sx = u + np.sign(256 - u) * inset
        sy = v + self.offset * (512 / 1122)
        cloth = cv2.remap(
            self.photo,
            (sx + 0.5) * (1122 / 512) - 0.5,
            (sy + 0.5) * (1122 / 512) - 0.5,
            cv2.INTER_CUBIC,
        )
        alpha = cv2.remap(self.textile, sx, sy, cv2.INTER_LINEAR)
        alpha += (ease((q - e + 1.3) / 2.6) - alpha) * blend
        return cloth, alpha

    def render(self, frame, controls):
        u, v = self.project(controls)
        out = self.room.copy()
        panel = out[:, self.region]
        split = round(317 * self.scale)
        limit = round(416 * self.scale)
        cloth, cloth_mask = self.garment(u[split:], v[split:])
        # Outside this band the head opacity is exactly zero, including
        # the maximum permitted lean. Avoid full-width optical-flow sampling.
        radius = round(192 * self.scale)
        band = slice(self.half - radius, self.half + radius)
        x, y = u[:limit, band], v[:limit, band]
        gray = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
        # Track the high-frequency residual and silhouette on the *current*
        # neural geometry. Do not reintroduce the original eyes or closed lips.
        if not hasattr(self.local, "flow"):
            self.local.flow = cv2.DISOpticalFlow_create(cv2.DISOPTICAL_FLOW_PRESET_FAST)
            self.local.flow.setVariationalRefinementIterations(2)
        field = self.local.flow.calc(gray, self.reference, None)
        field = cv2.GaussianBlur(field, (0, 0), 2.5)
        field = cv2.remap(field, x, y, cv2.INTER_LINEAR)
        sx, sy = x + field[..., 0], y + field[..., 1] + self.offset * (512 / 1122)
        opacity = cv2.remap(self.alpha, sx, sy, cv2.INTER_LINEAR)
        opacity *= ease((162 - abs(x - 256)) / 26)
        detail = cv2.remap(
            self.fine,
            (sx + 0.5) * (1122 / 512) - 0.5,
            (sy + 0.5) * (1122 / 512) - 0.5,
            cv2.INTER_LINEAR,
        )
        if self.skeleton is None:
            hair = ease((163 - y) / 42)
            skin = ease((abs(x - 256) - 56) / 20) + ease((y - 319) / 25)
            detail *= 0.82 * hair + 0.36 * (1 - hair) * np.minimum(1, skin)
        detail *= ease((opacity - 0.7) / 0.3)
        head = cv2.addWeighted(
            frame, 1.48, cv2.GaussianBlur(frame, (5, 5), 1.05), -0.48, 0
        )
        head = cv2.remap(head, x, y, cv2.INTER_CUBIC)
        head = np.clip(head + detail[:, :, None] + 0.5, 0, 255).astype("uint8")
        # Let the neck follow the head. Move the collar with the chest.
        neck = ease((100 - abs(u[split:limit] - 256)) / 44)
        fade = ease((v[split:limit] - (326 + 47 * neck)) / 30)
        panel[:limit, band] = cv2.blendLinear(
            head, panel[:limit, band], opacity, 1 - opacity
        )
        torso = cv2.blendLinear(
            cloth, self.room[split:, self.region], cloth_mask, 1 - cloth_mask
        )
        panel[split:limit] = cv2.blendLinear(
            torso[: limit - split], panel[split:limit], fade, 1 - fade
        )
        panel[limit:] = torso[limit - split :]
        return out
