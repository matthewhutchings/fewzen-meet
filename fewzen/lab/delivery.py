"""Local English direction and acoustic take selection on 24 kHz mono speech."""
import re
import numpy as np

VOX_REVISION = "d52725898a0675703f7f9ddc5a4d1a3cdbb99032"
STYLES = {
    "conversational": "British English. Relaxed, warm, curious. Speaking quietly to one friend, pause to let the question land, with a small smile at the end.",
    "presenter": "British English. Confident, engaging presenter. Clear, measured speech, emphasise the key phrase and let the sentence settle.",
    "storytelling": "British English. Intimate storytelling. Reflective and expressive, vary the pace, pause before a discovery, then gently lift the energy.",
}


def direction(style, item, override="automatic"):
    mood = override if override != "automatic" else item.get("emotion", "neutral")
    if mood == "neutral":
        mood = {"invite": "warmth", "promise": "confidence", "assure": "reassurance",
                "question": "curiosity"}.get(item.get("cue"))
    return STYLES[style] + (f" Convey subtle {mood}." if mood and mood != "neutral" else "")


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


def synthesize(model, settings, reference):
    from scipy.signal import resample_poly

    chunks = list(model.generate(**settings, ref_audio=str(reference)))
    if not chunks:
        raise ValueError("Empty VoxCPM2 take")
    wave = np.concatenate([np.asarray(c.audio, dtype="f").reshape(-1) for c in chunks])
    sr = chunks[0].sample_rate
    patch = model.patch_size * model.audio_vae.decode_chunk_size
    if len(wave) >= (settings["max_tokens"] - 1) * patch:
        raise ValueError("Truncated VoxCPM2 take")
    return resample_poly(wave, 24000, sr).astype("f")
