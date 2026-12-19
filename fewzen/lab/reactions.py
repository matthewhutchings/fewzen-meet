"""Fit upper-face and postural motion from local LivePortrait trajectories.

The audio model keeps exclusive control of articulation. No template images,
identities, lip motion, speech or camera translations are transferred.
"""

from functools import lru_cache
import hashlib
import io

import numpy as np
from scipy.ndimage import gaussian_filter1d
from scipy.interpolate import PchipInterpolator
from scipy.spatial.transform import Rotation

# LivePortrait 9b294b3d0536135442ea73cb01e6cb3ca7029dd3, included in the lab.
REFERENCES = {
    "d8": "099afc34d40794aa733644af76dcd1bc387573c381a82340018df7019a06d68e",
    "d5": "91f2863838a089fe418b22864e7c48ac1f2b9d4513afb033a9d9dd5979a90b8c",
    "d7": "84aed70f3dd01ebd818c51fc11762eeff51efeef05b1f15a660b105c4c0748da",
}
UPPER = [0, 1, 2, 3, 4, 5, 7, 10, 13, 16]


@lru_cache(maxsize=1)
def references():
    from laughter import TEMPLATE, _Arrays

    curves = []
    for name, digest in REFERENCES.items():
        path = TEMPLATE.with_name(name + ".pkl")
        raw = path.read_bytes()
        if hashlib.sha256(raw).hexdigest() != digest:
            raise ValueError(f"Unexpected motion template {path.name}")
        data = _Arrays(io.BytesIO(raw)).load()
        fps = data["output_fps"]
        poses = data["motion"]
        exp = np.vstack([p["exp"] for p in poses])[:, UPPER, :2]
        r = np.vstack([p["R_d"] for p in poses])
        # Convert the row-vector convention back to the director's Euler axes.
        degrees = Rotation.from_matrix(r.transpose(0, 2, 1)).as_euler(
            "xyz", degrees=True
        )
        coeff = np.column_stack((degrees, exp.reshape(len(r), -1)))
        # Drop the reference's static expression and camera position. Keep
        # the coordinated timing of small brow, cheek and pose changes.
        coeff = gaussian_filter1d(coeff, 0.038 * fps, axis=0) - gaussian_filter1d(
            coeff, 0.79 * fps, axis=0
        )
        coeff[:, :3] = np.clip(coeff[:, :3], [-3, -2, -2], [3, 2, 2])
        coeff[:, 3:] = np.clip(coeff[:, 3:], -0.009, 0.009)
        duration = (len(coeff) - 1) / fps
        curves.append((PchipInterpolator(np.arange(len(coeff)) / fps, coeff), duration))
    return curves


def trajectory(time):
    """Crossfade only pose coefficients, with time anchored to camera frames."""
    curves = references()
    # Different speeds and phases keep eye and head activity independent of
    # the length of the 60-frame packets used by the private camera.
    mix = 0
    weights = 0
    for i, (curve, length) in enumerate(curves):
        at = (time * (0.97, 1.07, 0.93)[i] + length * (0.16, 0.63, 0.35)[i]) % length
        fade = np.minimum(at, length - at)
        w = np.sin(np.clip(fade / 0.62, 0, 1) * np.pi / 2) ** 2
        w *= 0.66 + 0.33 * np.sin(0.92 * time + i * 2.1)
        mix = mix + curve(at) * w[:, None]
        weights = weights + w * w
    return mix / np.maximum(1, np.sqrt(weights))[:, None]


def accompany(action, time, energy):
    """Combine live speech accents with the motion of the upper face."""
    part = trajectory(time)
    gain = 0.50 + 0.26 * action.speech
    pitch, yaw, roll = (part[:, :3] * gain[:, None]).T
    action.pitch += pitch
    action.yaw += yaw
    action.roll += roll
    movement = part[:, 3:].reshape(len(time), len(UPPER), 2)
    # Dampen template eyelid changes. The portrait has its own blinks.
    movement[:, -2:] *= 0.28
    action.expression[:, UPPER, :2] += movement * gain[:, None, None] * 0.86
    # Let cheeks and lids react along with a stressed syllable. Release
    # through the cheeks more slowly than the jaw.
    voice = gaussian_filter1d(energy, 2.5) * action.speech
    action.expression[:, 3, 1] -= 0.0032 * voice
    action.expression[:, 7, 1] -= 0.0027 * voice
    action.blink = np.maximum(action.blink, 0.10 * voice)
    # Carry the slow component into the clavicles, without jaw-driven bobbing.
    action.body[:, 3] += 0.11 * roll
    if action.body.shape[1] > 4:
        action.body[:, 4] -= 0.14 * yaw
    return action
