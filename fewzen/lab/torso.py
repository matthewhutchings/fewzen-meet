"""Upper-body camera for the three local portraits.

Coordinates use the face camera's 512-pixel calibration. The rig extends the
visible portion of the garment to mid bicep. No additional body photo is needed.
"""

import cv2
import numpy as np

from acting import ease


# Distance from each side of the original photograph to the sleeve seam at
# shoulder height, measured on the foreground mask. Slopes are in camera units.
SLEEVES = {
    "relaxed": (19, 12, 0.54, 66, 60),
    "studio": (28, 29, 0.65, 67, 62),
    "business": (17, 8, 0.32, 60, 57),
}


def bell(x):
    return np.exp(-0.5 * x * x)


def cloth_normals(q, v, seam, side):
    """Approximate tension folds from the armpit and across the upper sleeve."""
    x = q - seam
    y = v - 555
    # Cloth falls differently at either arm. Fade out the underarm seam
    # above the actual join so the upper seams come from the portrait.
    crease = x - 0.049 * y + 0.00085 * y * y + side * 1.8
    light = -0.20 * bell(crease / 3.4) - 0.105 * bell((crease + 3) / 10)
    light += 0.062 * bell((crease - 9) / 6) * bell(y / 80)
    light -= 0.065 * bell((x - 5) / 23) * bell((y - 43) / 46)
    for distance, angle, size, width in (
        (21, 0.78, 0.115, 4),
        (48, 0.46, 0.086, 6),
        (92, 0.19, 0.084, 6.5),
    ):
        line = y - distance + side * 7 + (angle + 0.07 * side) * x + 0.0028 * x * x
        light += (
            size
            * (0.76 * bell((line - 1.6 * width) / width) - bell(line / width))
            * bell((x + 27) / 28)
        )
    # Shallow tension lines fan out towards the chest.
    line = y - 76 + (0.26 - 0.07 * side) * x
    light += (0.028 * bell((line + 14) / 9) - 0.047 * bell(line / 9)) * bell(
        (x - 30) / 32
    )
    light -= 0.026 * bell((x - 27 - 0.18 * y) / 12)
    light += (
        0.026
        * bell((y - 112 + 0.57 * x + 0.002 * x * x + 13 * side) / 13)
        * bell((x - 61) / 57)
    )
    return light


class Garment:
    """Material coordinates for collar, front panels and two set-in sleeves."""

    left, top = -116, 266
    density = 2

    def __init__(self, name, photo, matte, offset):
        # Prepare static material once. Keep the actual weave right to the
        # edge of the shot, independently of how the skeleton is posed.
        u = np.arange(self.left, 512 - self.left, 0.5, dtype="f")[None, :]
        v = np.arange(self.top, 800, 0.5, dtype="f")[:, None]
        a, b, slope, sl, sr = SLEEVES[name]
        side = np.where(u < 256, np.float32(-1), np.float32(1))
        seam = np.where(u < 256, np.float32(sl), np.float32(sr))
        q = np.minimum(u, 511 - u)
        below = np.maximum(v - 450, 0)
        # The deltoid rounds into a nearly upright upper arm.
        edge = np.where(u < 256, np.float32(a), np.float32(b)) - slope * (
            0.16 * below + 0.84 * 98 * (1 - np.exp(-below / 98))
        )
        end = 639 - offset
        # The two sleeves terminate at different places in the photo. The
        # upper arm follows the original seam. Below it the UVs span the cap.
        across = ease((seam + 5 - q) / (seam + 5 - np.minimum(edge, 40)))
        inset = np.maximum(0, 6 - edge) * across
        sx = u - side * inset
        # Preserve the shirt placket and angle of the two jacket lapels.
        distance = 17 if name == "business" else 38
        drop = np.maximum(0, v - end + distance)
        sy = v - drop + (distance - 2) * (1 - np.exp(-drop / distance))
        stretch = ease((v - end + distance) / (distance + 7))
        distortion = ease((v - end + 12) / 145)
        sx -= (
            side * (0.00075 * (v - end) ** 2 - 0.038 * (v - end)) * across * distortion
        )
        if name == "business":
            lapel = ease((q - 79) / 71) * ease((253 - q) / 48)
            sx += side * (v - sy) * lapel * (0.29 - 0.125 * ease((q - 158) / 44))
        sy = sy + offset + np.zeros_like(u)
        sx = sx.astype("f")
        sy = sy.astype("f")
        px, py = (sx + 0.5) * 1122 / 512 - 0.5, (sy + 0.5) * 1122 / 512 - 0.5
        self.mask = cv2.remap(matte, sx, sy, cv2.INTER_LINEAR)
        self.mask += (ease((q - edge + 1.25) / 2.5) - self.mask) * ease((v - 447) / 16)

        def material(image, mx=px, my=py):
            return cv2.remap(
                image, mx, my, cv2.INTER_CUBIC, borderMode=cv2.BORDER_REFLECT_101
            ).astype("f")

        cloth = material(photo)
        soft = cv2.GaussianBlur(photo, (0, 0), 5.4)
        broad = material(soft)
        if name == "business":
            # Keep a crisp boundary between the dark lapel and the white shirt.
            broad = np.clip(broad, cloth - 9, cloth + 9)
            # The breast pocket ends just below the crop.
            pocket = (
                (u > 256)
                * ease((q - 63) / 8)
                * ease((154 - q) / 18)
                * ease((v - end + 3) / 12)
            )
            below_pocket = material(soft, px, (sy - 74) * 1122 / 512)
            broad += (below_pocket - broad) * pocket[:, :, None]
        cloth += (broad - cloth) * stretch[:, :, None]
        if name == "business":
            # Only the button itself repeats at the measured 84-unit spacing.
            button_y = (v - 564 + 42) % 84 - 42
            button = (
                ease((15 - abs(u - 256)) / 8)
                * ease((19 - abs(button_y)) / 10)
                * ease((v - 590) / 29)
            )
            patch = material(
                photo,
                px,
                ((button_y + 564 + offset + 0.5) * 1122 / 512 - 0.5)
                + np.zeros_like(px),
            )
            cloth += (patch - cloth) * button[:, :, None]
        # Restore fibres in the inferred portion from the same fabric. The
        # weave has a fixed scale on the garment and follows its 3D position.
        area = (
            photo[-142:-12, 164:277] if name == "business" else photo[-155:-15, 424:710]
        )
        weave = cv2.cvtColor(area, cv2.COLOR_BGR2GRAY).astype("f")
        weave -= cv2.GaussianBlur(weave, (0, 0), 5.4)
        grain = cv2.remap(
            weave,
            (u + v * 0.13) * 2.19,
            (v - u * 0.075) * 2.19,
            cv2.INTER_LINEAR,
            borderMode=cv2.BORDER_REFLECT_101,
        )
        np.clip(grain, -11, 11, out=grain)
        grain *= 1.19 * np.maximum(stretch, ease((inset - 5) / 29))
        folds = cloth_normals(q, v, seam, side)
        folds *= ease((v - end + 36) / 66)
        if name == "studio":
            folds *= 1.30
        elif name == "business":
            folds *= 1 - ease((q - 94) / 43)
        dim = 0.036 * ease((v - 490) / 228) + 0.092 * ease((26 - q) / 78)
        self.pixels = np.clip(
            cloth * (1 + folds - dim)[:, :, None] + grain[:, :, None] + 0.5, 0, 255
        ).astype("uint8")

    def sample(self, u, v):
        mx = (u - self.left) * self.density
        my = (v - self.top) * self.density
        return (
            cv2.remap(self.pixels, mx, my, cv2.INTER_LINEAR),
            cv2.remap(self.mask, mx, my, cv2.INTER_LINEAR),
        )


class UpperBody:
    """Skinned front surface in camera space, anchored at the seated pelvis."""

    focal = 1360.0
    pivot = 555.0  # vertical distance below camera centre
    centre = 271.0

    def __init__(self, name, u, v):
        # Precompute the distance to the front of a rounded rib cage and two
        # upper arms. Blend bone weights across the clavicles and armpits.
        self.u, self.v = np.broadcast_arrays(u, v)
        x = self.u - 255.5
        r = np.abs(x)
        self.side = np.sign(x)
        self.chest = ease((self.v - 325) / 116)
        self.shoulder = ease((r - 49) / 144) * ease((self.v - 311) / 108)
        _, _, _, a, b = SLEEVES[name]
        joint = 255.5 - np.where(x < 0, np.float32(a), np.float32(b))
        self.arm = ease((r - joint + 24) / 47) * ease((self.v - 405) / 122)
        ribs = np.sqrt(np.clip(1 - (x / 224) ** 2, 0.02, 1.0))
        arm_axis = 218 + 0.145 * (self.v - 455)
        deltoid = np.sqrt(np.clip(1 - ((r - arm_axis) / 75) ** 2, 0.01, 1.0))
        chest_z = 29 + (95 + 16 * bell((self.v - 525) / 80)) * ribs
        arm_z = 13 + 76 * deltoid
        self.z = 61 + self.chest * ((1 - self.arm) * chest_z + self.arm * arm_z - 61)
        self.lung = self.chest * ribs * (1 - self.arm) * bell((self.v - 470) / 159)
        self.neck = ease((self.v - 288) / 152)
        self.x = x * (1 - self.z / self.focal)
        self.y = (self.v - self.centre) * (1 - self.z / self.focal)
        self.xx = x
        self.yy = self.v - self.centre
        self.stepx = float(self.u[0, 1] - self.u[0, 0])
        self.stepy = float(v[1, 0] - v[0, 0])
        self.cols = np.arange(self.u.shape[1], dtype="f")[None, :]
        self.rows = np.arange(v.shape[0], dtype="f")[:, None]

    def project(self, controls):
        """Rotate upper arms at the shoulders, then rotate the spine as one."""
        # The live clock uses doubles. OpenCV's inverse maps require float32
        # both here and on the resampled offline clock.
        lean, forward, breath, shrug, turn, left, right = np.asarray(controls, dtype="f")
        reach = np.where(self.side < 0, left, right).astype("f")
        # Breathing expands the chest, lifts the two clavicles and carries
        # the head. Weight stays on the chair at the bottom of the shot.
        lift = (
            1.8 + 1.85 * self.shoulder
        ) * breath + 5.3 * shrug * self.shoulder * self.side
        x = self.x * (1 + 0.011 * breath * self.lung)
        y = self.y - lift * (1 - 0.68 * ease((self.v - 495) / 265))
        z = self.z + 8.5 * breath * self.lung
        # Rotate the upper arm from a shoulder joint. Its endpoint lags a
        # posture change and reaches slightly forward during phrase accents.
        ax, ay = self.side * 207, 159.0
        theta = -0.055 * reach * self.side * self.arm
        x, y = (
            ax + (x - ax) * np.cos(theta) - (y - ay) * np.sin(theta),
            ay + (x - ax) * np.sin(theta) + (y - ay) * np.cos(theta),
        )
        phi = 0.104 * reach * self.arm
        y, z = (
            ay + (y - ay) * np.cos(phi) - (z - 31) * np.sin(phi),
            31 + (y - ay) * np.sin(phi) + (z - 31) * np.cos(phi),
        )
        # The head counter-rotates above the shoulders to hold eye contact.
        yaw = (0.037 * turn + 0.022 * lean) * (0.52 + 0.48 * self.neck)
        pitch = -0.053 * forward
        roll = 0.026 * lean
        x, z = x * np.cos(yaw) + z * np.sin(yaw), z * np.cos(yaw) - x * np.sin(yaw)
        y -= self.pivot
        y, z = (
            y * np.cos(pitch) - z * np.sin(pitch),
            z * np.cos(pitch) + y * np.sin(pitch),
        )
        x, y = x * np.cos(roll) - y * np.sin(roll), y * np.cos(roll) + x * np.sin(roll)
        scale = self.focal / (self.focal - z)
        return x * scale - self.xx, (y + self.pivot) * scale - self.yy

    def inverse(self, controls):
        """Solve screen to neutral surface coordinates on the projection grid."""
        dx, dy = self.project(controls)
        fx, fy = dx, dy
        for _ in range(3):
            mx, my = self.cols - fx / self.stepx, self.rows - fy / self.stepy
            fx = cv2.remap(
                dx, mx, my, cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE
            )
            fy = cv2.remap(
                dy, mx, my, cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE
            )
        return fx, fy
