"""Local English direction and acoustic take selection on 24 kHz mono speech."""
import re
import numpy as np


def levels(wave):
    frames = wave[:len(wave) // 480 * 480].reshape(-1, 480)
    return np.sqrt(np.mean(frames ** 2, axis=1))


def pauses(wave):
    rms = levels(wave)
    quiet = rms < max(0.001, np.percentile(rms, 90) * 0.07)
    edges = np.flatnonzero(np.diff(np.r_[0, quiet, 0]))
    return [round((a + b) * 0.01, 3) for a, b in edges.reshape(-1, 2)
            if b - a >= 12 and a >= 8 and b <= len(rms) - 8]


def score(wave, text, style):
    """Rank delivery heuristically. This does not verify the words spoken."""
    rms = levels(wave)
    peak = np.percentile(rms, 95)
    voiced = rms[rms > max(peak * 0.09, 0.0001)]
    if not len(voiced):
        return -100.0
    # Prefer a plausible pace and some dynamics, penalise long gaps and overload.
    words = len(re.findall(r"[\w’']+", text))
    target = {"conversational": 2.85, "presenter": 2.65, "storytelling": 2.45}[style]
    seconds = len(wave) / 24000
    pace = abs(np.log((seconds + 0.1) / (max(1, words) / target + 0.25)))
    dynamics = min(1, float(np.std(voiced) / np.mean(voiced)))
    return round(float(0.45 * dynamics - pace - 2 * max(0, 0.54 - len(voiced) / len(rms))
                       - 12 * np.mean(np.abs(wave) >= 0.999)), 5)
