"""Verify the first spoken greeting against an independent, offline recogniser."""
from difflib import SequenceMatcher
from pathlib import Path
import re
import subprocess
import sys

import numpy as np

ROOT = Path(__file__).resolve().parents[2] / ".fewzen-avatar"


def words(text):
    return re.findall(r"[^\W\d_]+", text.casefold())


def greeting(text):
    prefix = words(text)[:2]
    return len(prefix) == 2 and prefix[0] in {"hi", "hello", "hey"}


def matches(text, heard):
    expected, actual = words(text)[:2], words(heard)[:2]
    if len(actual) != 2 or actual[0] != expected[0]:
        return False
    # Permit spelling variants, e.g. Chris / Kris or Christian / Kristian.
    def name(word):
        return re.sub(r"^ch", "k", word).replace("ph", "f")
    return SequenceMatcher(None, name(expected[1]), name(actual[1])).ratio() >= 0.72


def verify(text, wave):
    from scipy.signal import resample_poly

    # The voice environment runs MLX. Use the existing Whisper environment
    # through a bounded PCM pipe. Never send the expected greeting as a hint.
    pcm = resample_poly(wave[:4 * 24000], 2, 3)
    result = subprocess.run(
        [str(ROOT / "env/bin/python"), str(Path(__file__).resolve())],
        input=np.pad(pcm, (5440, 4000)).astype("<f4").tobytes(),
        stdout=subprocess.PIPE,
        check=True,
        timeout=30,
    )
    return matches(text, result.stdout.decode())


if __name__ == "__main__":
    from faster_whisper import WhisperModel

    model = WhisperModel(str(ROOT / "whisper"), device="cpu", compute_type="int8",
                         cpu_threads=3, local_files_only=True)
    pcm = np.frombuffer(sys.stdin.buffer.read(), dtype="<f4").copy()
    segments, _ = model.transcribe(pcm, language="en", beam_size=2, temperature=0,
                                   condition_on_previous_text=False, max_new_tokens=64)
    print(" ".join(s.text for s in segments))
