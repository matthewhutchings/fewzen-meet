"""Optional speech constraints for the 21-point portrait driver."""

import numpy as np
from oral import CONTACT_LEAD, FPS

SEARCH_FRAMES = FPS * 0.060


def shape_contacts(cues: np.ndarray) -> np.ndarray:
    """Keep the tongue and lower lip engaged through the sound's release."""
    out = cues.copy()
    # Each cue already anticipates the sound. Sustain for a fraction of one
    # frame, so fast tongue contacts survive the transition into the vowel.
    out[1:, :2] = np.maximum(cues[1:, :2], 0.81 * cues[:-1, :2])
    # Between adjacent contacts such as "move the", let the earlier
    # labiodental give way as the tongue comes forward.
    out[:, 1] *= 1 - 0.82 * out[:, 0] ** 2
    return out


def closures(phones: list, aperture: np.ndarray) -> np.ndarray:
    """Snap P/B/M to the nearest predicted lip closure within 60 ms."""
    frames = np.arange(len(aperture))
    weights = np.zeros_like(aperture)
    previous = 0
    for phone, end in phones:
        t = (previous + end) * FPS / 2 - CONTACT_LEAD
        previous = end
        if phone not in {"p", "b", "m"}:
            continue
        candidate = np.flatnonzero(np.abs(frames - t) <= SEARCH_FRAMES)
        if not len(candidate):
            continue
        score = aperture[candidate] + 0.006 * (candidate - t) ** 2
        center = candidate[np.argmin(score)]
        width = 0.57 if phone == "m" else 0.50
        weights = np.maximum(weights, np.exp(-0.5 * ((frames - center) / width) ** 2))
    return weights


def articulate(
    source: np.ndarray, poses: np.ndarray, phones: list, cues: np.ndarray
) -> np.ndarray:
    """Nudge lip controls before the neural warp. No image-space lip stretching."""
    if not phones:
        return poses
    # Source-relative vertical separation of jaw and upper-lip controls.
    # Measured on registered faces at 512 px. 0.014 is a seal, 0.025 gives
    # a thin upper-tooth reveal, and 0.036 leaves space for the tongue tip.
    delta = poses[:, (19, 20), 1] - source[0, (19, 20), 1]
    aperture = delta[:, 0] - delta[:, 1]
    sealed = closures(phones, aperture)
    th, fv, _ = cues.T
    lip = (1 - sealed) * fv
    tongue = th * (1 - sealed) * (1 - lip)
    # Give the top lip more travel on F/V. On TH the jaw drops slightly.
    adjust = np.clip(0.025 - aperture, -0.023, 0.012) * lip
    space = np.clip(0.036 - aperture, -0.006, 0.010) * tongue
    close = np.clip(aperture - 0.014, 0, 0.016) * sealed
    result = poses.copy()
    result[:, 19, 1] += 0.44 * adjust + 0.65 * space - 0.53 * close
    result[:, 20, 1] -= 0.56 * adjust + 0.35 * space - 0.47 * close
    return result
