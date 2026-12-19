# ruff: noqa: INP001 - the lab runs directly from this directory
"""Drive one explicitly cued chuckle with LivePortrait motion and local audio."""

import hashlib
import io
import pickle
from functools import lru_cache

import numpy as np
from accelerate import cache
from ampixa_talkinghead.ops.motion_stitch import (
    bin66_to_degree,
    get_rotation_matrix,
    transform_keypoint,
)
from numpy._core.multiarray import _reconstruct
from oral import ramp
from performance import FPS, STEP, Director
from scipy.ndimage import gaussian_filter1d
from scipy.spatial.transform import Rotation

TEMPLATE = cache / "LivePortrait/assets/examples/driving/laugh.pkl"
DIGEST = "29ce3957d89169489bda7f2a20dd983643ca2a5a9e9bd8379c290f0d9f9af9ce"
NOISE_FLOOR = 1e-4
MIN_ACTIVE = 4


class _Arrays(pickle.Unpickler):
    """Read only NumPy arrays from the pinned local motion file."""

    def find_class(self, module: str, name: str) -> object:
        """Allow exactly the three constructors in the pinned template."""
        return {
            ("numpy", "ndarray"): np.ndarray,
            ("numpy", "dtype"): np.dtype,
            ("numpy.core.multiarray", "_reconstruct"): _reconstruct,
        }[module, name]


@lru_cache(maxsize=1)
def template() -> dict[str, np.ndarray]:
    """Check the original LivePortrait file before deserialising any arrays."""
    data = TEMPLATE.read_bytes()
    if hashlib.sha256(data).hexdigest() != DIGEST:
        raise ValueError(TEMPLATE)
    motion = _Arrays(io.BytesIO(data)).load()
    if motion["output_fps"] != FPS:
        raise ValueError(TEMPLATE)
    return {
        k: np.concatenate([pose[k] for pose in motion["motion"]])
        for k in ("R", "exp", "t")
    }


def timing(audio: np.ndarray) -> tuple[np.ndarray, ...]:
    """Map the active part of the recording to the template's rise and release."""
    if not audio.size or not np.isfinite(audio).all():
        msg = "Expected one short, isolated laugh."
        raise ValueError(msg)
    samples = np.pad(audio, (0, -len(audio) % STEP)).reshape(-1, STEP)
    rms = np.sqrt(np.mean(samples**2, axis=1))
    active = np.flatnonzero(rms > max(NOISE_FLOOR, 0.085 * rms.max()))
    if len(active) < MIN_ACTIVE:
        msg = "No sustained sound found in the chuckle clip."
        raise ValueError(msg)
    start, end = active[0], active[-1]
    frames = np.arange(len(samples))
    phase = np.interp(frames, [start - 10, start, end, end + 10], [0, 9, 43, 53])
    # The grin forms before the jaw opens, then lingers for a few frames.
    smile = ramp((frames - start + 9) / 10) * ramp((end + 15 - frames) / 14)
    pulse = gaussian_filter1d(rms / rms.max(), 0.62)
    pulse /= pulse.max()
    jaw = np.interp(frames + 0.65, frames, pulse)
    rebound = np.interp(frames - 0.85, frames, gaussian_filter1d(pulse, 0.8))
    return phase, smile, jaw, rebound


def sample(values: np.ndarray, phase: np.ndarray) -> np.ndarray:
    """Interpolate motion coefficients before the renderer deforms the face."""
    idx = phase.astype(int)
    part = (phase - idx).reshape(-1, *([1] * (values.ndim - 1)))
    return values[idx] + part * (
        values[np.minimum(idx + 1, len(values) - 1)] - values[idx]
    )


class LaughDirector(Director):
    """Apply a relative expression to the current portrait, keeping its identity."""

    def direct(self, name: str, audio: np.ndarray, *, previous: bool = False) -> tuple:
        """Preserve the source pose and time the jaw and head to separate cues."""
        if previous:
            return super().direct(name, audio, previous=True)
        phase, smile, jaw, rebound = timing(audio)
        motion = template()
        bg, info, volume = self.portrait(name)
        source = transform_keypoint(info)
        rotation = get_rotation_matrix(
            *(bin66_to_degree(info[k]) for k in ("pitch", "yaw", "roll"))
        )
        strength = 0.83 * smile
        relative = motion["R"] @ motion["R"][0].T
        axis = sample(Rotation.from_matrix(relative).as_rotvec(), phase)
        axis *= (0.8 * strength)[:, None]
        axis[:, 0] -= 0.022 * smile * (rebound - 0.25)
        head = Rotation.from_rotvec(axis).as_matrix() @ rotation
        # The template holds the mouth wide open. Use the sound to animate
        # the jaw independently of the cheeks, lifted corners and lower lids.
        expr = sample(motion["exp"], phase) - motion["exp"][0]
        expr *= strength[:, None, None]
        expr[:, 19, 1] *= 0.16 + 0.67 * jaw
        expr[:, 14, 1] -= 0.012 * strength
        expr[:, 17, 1] += 0.0035 * strength
        expr[:, (3, 7), 1] -= 0.006 * strength[:, None]
        shift = sample(motion["t"], phase) - motion["t"][0]
        shift *= 0.62 * strength[:, None]
        shift[:, 1] += 0.009 * rebound * smile
        target = (
            info["kp"].reshape(1, 21, 3) @ head + info["exp"].reshape(1, 21, 3) + expr
        )
        target *= info["scale"][..., None]
        target[:, :, :2] += info["t"][:, None, :2] + shift[:, None, :2]
        poses = np.concatenate(
            [self.nets.stitch(source, pose[None]) for pose in target]
        )
        lid = np.clip(strength * (0.39 + 0.48 * rebound), 0, 0.75)
        eyes = np.stack([1 - lid, lid, np.zeros_like(lid)], axis=1)
        return bg, volume, source, poses.astype("f"), eyes
