"""Private, reference-conditioned dialogue for scripted films on Apple Silicon."""

from hashlib import sha256
import json
import os
import random
import re
import sys
from pathlib import Path
import subprocess
import tempfile

import numpy as np
from voices import rate
import delivery
import greeting_check
from phone_clock import PhoneClock

ROOT = Path(__file__).resolve().parents[2]
LOCAL = ROOT / ".fewzen-avatar" / "matthew"
DATA = ROOT / "matthew-ai-voice-training-upload"
GENERATOR = "ming-tuned"
REVISION = "ffd36ab5764c39c7e5565dfed66a3aeeced58ab9"
MING = LOCAL / "ming"
LANGUAGES = json.loads(Path(__file__).with_name("languages.json").read_text())
DEFAULT_SEED = 217


def features(wave):
    """Pitch-insensitive cepstral features on a 10 ms clock."""
    from scipy.fft import dct
    from scipy.signal import stft

    freq, times, spec = stft(wave, fs=rate, nperseg=600, noverlap=360, nfft=1024)
    # Smooth out individual harmonics with triangular filters on a mel scale.
    edges = 700 * (np.geomspace(1 + 75 / 700, 1 + 8400 / 700, 42) - 1)
    slopes = freq - edges[:, None]
    bank = np.maximum(
        0,
        np.minimum(
            slopes[:-2] / np.diff(edges)[:-1, None],
            -slopes[2:] / np.diff(edges)[1:, None],
        ),
    )
    energy = np.log(np.maximum(bank @ (abs(spec) ** 2), 1e-10))
    cepstra = dct(energy, norm="ortho", axis=0)[:15].T
    cepstra -= cepstra.mean(axis=0)
    cepstra /= np.maximum(cepstra.std(axis=0), 1)
    cepstra[:, 0] *= 1.5
    return times, cepstra / np.maximum(
        np.linalg.norm(cepstra, axis=1, keepdims=True), 1e-6
    )


def align(guide, phones, wave):
    """Transfer phone boundaries from a same-text guide. Never stretch the audio."""
    a, x = features(guide)
    b, y = features(wave)
    # Dynamic time warping with a mild preference for local, diagonal steps.
    cost = 1 - x @ y.T + 0.55 * abs(a[:, None] / a[-1] - b / b[-1])
    n, m = cost.shape
    path = np.zeros((n, m), dtype=np.uint8)
    acc = np.full((n + 1, m + 1), np.inf)
    acc[0, 0] = 0
    for k in range(n + m - 1):
        i = np.arange(max(0, k - m + 1), min(n, k + 1))
        j = k - i
        choices = np.stack([acc[i, j], acc[i, j + 1] + 0.18, acc[i + 1, j] + 0.18])
        path[i, j] = choices.argmin(axis=0)
        acc[i + 1, j + 1] = cost[i, j] + choices.min(axis=0)
    i, j = n - 1, m - 1
    sums, counts = np.zeros(n), np.zeros(n)
    while i >= 0 and j >= 0:
        sums[i] += b[j]
        counts[i] += 1
        step = path[i, j]
        i -= int(step != 2)
        j -= int(step != 1)
    # The final padded STFT frame can be up to one hop past the PCM end.
    mapping = np.minimum(sums / counts, len(wave) / rate)
    mapping[0], mapping[-1] = 0, len(wave) / rate
    a[-1] = len(guide) / rate
    ends = np.interp([end for _, end in phones], a, mapping)
    ends[-1] = len(wave) / rate
    return [[p, round(float(t), 5)] for (p, _), t in zip(phones, ends)]


def reference(data):
    name = "clips/matthew-013.wav"
    manifest = data / "manifest.json"
    if not manifest.is_file():
        raise FileNotFoundError(
            f"Matthew requires the approved local dataset at {data}."
        )
    clips = json.loads(manifest.read_text())
    matches = [c for c in clips if c["file"] == name]
    if len(matches) != 1 or matches[0].get("speaker") != "Matthew Hutchings":
        raise ValueError("Check the Matthew speaker and clip 013 in the voice manifest")
    text = matches[0]["transcript"].strip()
    audio = data / name
    if (
        not text
        or not audio.is_file()
        or not audio.resolve().is_relative_to(data.resolve())
    ):
        raise ValueError("Missing local reference audio or transcript for clip 013")
    return audio, text


def speech_settings(speech):
    settings = {"generator": GENERATOR, "delivery": "conversational", "takes": 1}
    if speech is not None:
        if not isinstance(speech, dict):
            raise ValueError("Invalid speech settings")
        settings.update(speech)
    if (settings["generator"] != GENERATOR or settings["delivery"] != "conversational"
            or type(settings["takes"]) is not int or settings["takes"] not in (1, 2, 3)):
        raise ValueError("Only Ming 3.0 Tuned is enabled for Matthew narration")
    return settings


def ming_text(text):
    # Keep human-readable captions. Only the synthesis input uses the native cue.
    # Collapse a comma and ellipsis around the cue so Ming supplies the pause once.
    text = re.sub(r",\s+um+(?:\.{3}|…)(?=\s)", " [Uhm]", text, flags=re.I)
    return re.sub(r"(?<!\[)\bum+\b(?!\])", "[Uhm]", text, flags=re.I)


def load_ming():
    if not (MING / "model.safetensors").is_file() or not (MING / "mac/ming_tts.py").is_file():
        raise FileNotFoundError("Ming 3.0 Tuned is required. Run bash fewzen/lab/setup-matthew.sh")
    os.environ.update(HF_HUB_OFFLINE="1", TRANSFORMERS_OFFLINE="1", TOKENIZERS_PARALLELISM="false",
                      PYTORCH_ENABLE_MPS_FALLBACK="1")
    # Avoid shadowing Hugging Face accelerate with the lab's accelerate.py.
    lab = str(Path(__file__).resolve().parent)
    if lab in sys.path:
        sys.path.remove(lab)
        sys.path.append(lab)
    sys.path[:0] = [str(MING / "mac"), str(MING / "source")]
    import torch
    from loguru import logger
    from ming_tts import MingTTS

    logger.disable("modeling_bailingmm")  # The upstream debug output includes the private prompt.
    torch.set_num_threads(5)
    return MingTTS(str(MING), device="mps", text_normalization=False, cache_prompts=False)


class Matthew:
    def __init__(self, language="en", direct=False, speech=None):
        self.speech = speech_settings(speech)
        self.generator = GENERATOR
        if language not in LANGUAGES:
            raise ValueError("Unsupported Ming language")
        self.selection = None
        self.language = language
        os.environ["HF_HUB_OFFLINE"] = "1"
        self.path, self.transcript = reference(DATA)
        self.digest = sha256(self.path.read_bytes()).hexdigest()
        self.model = None
        self.clock = None
        self.clock_version = "ctc-en-1"

    def speak(self, text, voice, speed, seed=DEFAULT_SEED):
        self.selection = None
        if voice != "matthew" or self.generator != GENERATOR:
            raise ValueError("Only Ming 3.0 Tuned is enabled")
        style = self.speech["delivery"]
        check_greeting = self.language == "en" and greeting_check.greeting(text)
        count = self.speech["takes"]
        seeds = [(seed + 104729 * i) % 2**32 for i in range(count)]
        if check_greeting:
            # Only use fallback seeds if no requested candidate passed.
            seeds.extend(k for k in (405, 217, 831, 1009) if k not in seeds)
            seeds = seeds[:count + 2]
        candidates, rejected = [], []
        for i, candidate in enumerate(seeds):
            if i >= count and candidates:
                break
            try:
                audio = self.take(text, candidate)
                paced = self.say(text, speed, candidate, audio) if check_greeting else None
            except ValueError as exc:
                if i + 1 == len(seeds) and not candidates:
                    raise
                print(f"Rejected take {i + 1}: {exc}", flush=True)
                continue
            if check_greeting and not greeting_check.verify(text, paced):
                rejected.append(candidate)
                print(f"Rejected take {i + 1}: unclear greeting", flush=True)
                continue
            candidates.append((delivery.score(audio, text, style), candidate, audio, paced))
        if not candidates:
            raise ValueError("Could not verify the greeting. Check the name or try another seed.")
        _, seed, chosen, paced = max(candidates, key=lambda c: c[0])
        self.selection = dict(seed=seed, scores=[dict(seed=k, score=v) for v, k, _, _ in candidates])
        if check_greeting:
            self.selection.update(greetingVerified=True, rejectedGreetings=rejected)
        wave = paced if check_greeting else self.say(text, speed, seed, chosen)
        if self.clock is None:
            self.clock = PhoneClock()
        phones = self.clock.measure(wave)
        if not phones:
            raise ValueError("Could not measure Ming phone timings")
        self.direct_timing = True
        return wave, phones

    def take(self, text, seed=DEFAULT_SEED):
        import soundfile as sf

        settings = dict(task="BASIC", controls={"speed": "中速"},
                        language_id=LANGUAGES[self.language]["ming"], text=ming_text(text) if self.language == "en" else text,
                        prompt_text=self.transcript, use_spk_emb=True, raw_text=True)
        key = json.dumps([GENERATOR, REVISION, self.digest, settings, seed], sort_keys=True)
        cache = LOCAL / "takes" / GENERATOR
        cache.mkdir(mode=0o700, parents=True, exist_ok=True)
        dest = cache / (sha256(key.encode()).hexdigest() + ".wav")
        if dest.exists():
            wave, sr = sf.read(dest, dtype="float32")
            if sr != rate or wave.ndim != 1:
                raise ValueError(f"Invalid cached line in {dest}")
            return wave

        if self.model is None:
            self.model = load_ming()
        import torch
        from scipy.signal import resample_poly
        from math import gcd

        torch.manual_seed(seed)
        np.random.seed(seed)
        random.seed(seed)
        with torch.inference_mode():
            waveform = self.model.synthesize(prompt_wav_path=str(self.path), **settings)
        raw = waveform.detach().cpu().float().numpy().reshape(-1)
        sr = self.model.sample_rate
        factor = gcd(rate, sr)
        wave = resample_poly(raw, rate // factor, sr // factor).astype("f")
        if (
            not np.isfinite(wave).all()
            or not rate // 4 <= len(wave) < 60 * rate
            or abs(wave).max() < 0.009
        ):
            raise ValueError(
                "Empty or truncated Matthew take. Shorten the line or try another seed."
            )
        with tempfile.TemporaryDirectory(dir=cache) as tmp:
            partial = Path(tmp) / "take.wav"
            sf.write(partial, wave, rate, subtype="FLOAT")
            os.replace(partial, dest)
        return wave

    def say(self, text, speed=1.0, seed=DEFAULT_SEED, wave=None):
        if wave is None:
            wave = self.take(text, seed)
        if speed != 1.0:
            wave = np.frombuffer(
                subprocess.run(
                    [
                        "ffmpeg",
                        "-nostdin",
                        "-v",
                        "error",
                        "-f",
                        "f32le",
                        "-ar",
                        str(rate),
                        "-ac",
                        "1",
                        "-i",
                        "-",
                        "-af",
                        f"atempo={speed}",
                        "-f",
                        "f32le",
                        "-",
                    ],
                    input=wave.tobytes(),
                    stdout=subprocess.PIPE,
                    check=True,
                ).stdout,
                dtype="<f4",
            )
        active = np.flatnonzero(abs(wave) > 0.009)
        if not len(active):
            raise ValueError("Silent Matthew take")
        return wave[max(0, int(active[0]) - 1080) : int(active[-1]) + 3000]
