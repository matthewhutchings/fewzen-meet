"""Record local film dialogue and map mouth cues to the final speech clock."""

import json
import re
import subprocess
import sys
from pathlib import Path
import numpy as np
from voices import Kokoro, rate, voices

EMOTIONS = ("neutral", "curiosity", "concern", "confidence", "amusement")
CUES = ("promise", "question", "explain", "example", "assure", "invite")


def validate(script):
    lang = script.get("language", "en")
    if lang not in ("en", "es", "it") or (
        lang != "en" and script.get("voice") != "matthew"
    ):
        raise ValueError(
            "Use en, es or it. Spanish and Italian film narration requires Matthew."
        )
    if script.get("voice") not in (*voices, "matthew"):
        raise ValueError("Choose matthew or a local Kokoro voice")
    lines = script["lines"]
    if not 1 <= len(lines) <= 30:
        raise ValueError("Use 1 to 30 short lines")
    facts = {s["id"] for s in script.get("source", {}).get("services", [])}
    for item in lines:
        line = item["line"]
        if (
            not isinstance(line, str)
            or not 1 <= len(line.strip()) <= 210
            or "\n" in line
        ):
            raise ValueError(
                "Use a single spoken line per beat, at most 210 characters"
            )
        if item.get("emotion", "neutral") not in EMOTIONS:
            raise ValueError("Choose an emotion from " + ", ".join(EMOTIONS))
        if item.get("expression", "neutral") not in (
            "neutral",
            "smile",
            "thinking",
            "looking",
        ):
            raise ValueError("Use neutral, smile, thinking or looking for expression")
        if (
            item["cue"] not in CUES
            or not 0.8 <= item["pace"] <= 1.2
            or not 160 <= item["pause"] <= 2400
        ):
            raise ValueError("Check cue, pace (0.8 to 1.2) and pause (160 to 2400 ms)")
        if not set(item.get("services", [])).issubset(facts):
            raise ValueError("Unknown service reference")
        if "seed" in item and (
            type(item["seed"]) is not int or not 0 <= item["seed"] < 2**32
        ):
            raise ValueError("Use a non-negative 32-bit integer for each voice seed")
    return lines


def narrate(script, engine):
    audio = [np.zeros(round(rate * 0.34), "f")]
    pos = len(audio[0])
    turns = []
    names = script.get("pronunciation", {})
    emotion = "neutral"
    for i, item in enumerate(validate(script)):
        emotion = item.get("emotion", emotion)
        spoken = item["line"]
        for name, value in names.items():
            spoken = re.sub(
                r"\b" + re.escape(name) + r"\b", lambda _: value, spoken, flags=re.I
            )
        options = {}
        if script["voice"] == "matthew":
            print(f"Matthew · line {i + 1}/{len(script['lines'])}", flush=True)
            if "seed" in item:
                options["seed"] = item["seed"]
        wav, phones = engine.speak(spoken, script["voice"], item["pace"], **options)
        wav = np.array(wav, dtype="f", copy=True)
        if (
            len(wav) < rate // 4
            or not np.isfinite(wav).all()
            or abs(wav).max() <= 0.009
        ):
            raise ValueError(f"Bad synthesis on line {i + 1}")
        # Only taper the trimmed silence. Preserve the model's phone clock.
        fade = np.linspace(0, 1, 96)
        wav[:96] *= fade
        wav[-96:] *= fade[::-1]
        end = pos + len(wav)
        turns.append(
            dict(
                start=pos / rate,
                reply=pos / rate,
                end=end / rate,
                phones=phones,
                cue=item["cue"],
                emotion=emotion,
                expression=item.get("expression", "neutral"),
                line=item["line"],
            )
        )
        audio.append(wav)
        # Both trimmers retain up to 125ms at the end, 45ms at the start.
        trailing = len(wav) - 1 - np.flatnonzero(np.abs(wav) > 0.009)[-1]
        gap = max(
            0,
            round(item["pause"] * rate / 1000)
            - trailing
            - (round(0.045 * rate) if i < len(script["lines"]) - 1 else 0),
        )
        pos = end + gap
        audio.append(np.zeros(gap, "f"))
    # Round up to a whole 30 fps frame, without changing the duration of speech.
    audio.append(np.zeros(-pos % (rate // 30), "f"))
    return np.concatenate(audio), turns


def record(source, out):
    script = json.loads(source.read_text())
    validate(script)
    if script["voice"] == "matthew":
        from matthew import Matthew

        engine = Matthew(script.get("language", "en"))
    else:
        engine = Kokoro()
    wav, turns = narrate(script, engine)
    out.mkdir(parents=True, exist_ok=True)
    # Two-pass loudness measurement. Linear gain keeps the natural dynamics.
    base = [
        "ffmpeg",
        "-hide_banner",
        "-nostdin",
        "-f",
        "f32le",
        "-ar",
        str(rate),
        "-ac",
        "1",
        "-i",
        "-",
    ]
    analysis = subprocess.run(
        [
            *base,
            "-af",
            "highpass=f=65,loudnorm=I=-16:TP=-1.5:LRA=9:print_format=json",
            "-f",
            "null",
            "-",
        ],
        input=wav.tobytes(),
        stderr=subprocess.PIPE,
        check=True,
    )
    report, _ = json.JSONDecoder().raw_decode(
        "{" + analysis.stderr.decode().rsplit("{", 1)[-1]
    )
    gain = min(-16 - float(report["input_i"]), -1.5 - float(report["input_tp"]))
    if not np.isfinite(gain):
        raise ValueError("Silent or invalid track")
    subprocess.run(
        [
            *base,
            "-loglevel",
            "error",
            "-af",
            f"highpass=f=65,volume={gain:.4f}dB",
            "-c:a",
            "pcm_s24le",
            "-y",
            str(out / "voice.wav"),
        ],
        input=wav.tobytes(),
        check=True,
    )
    (out / "timing.json").write_text(json.dumps(turns, ensure_ascii=False, indent=2))
    (out / "script.txt").write_text("\n\n".join(t["line"] for t in turns) + "\n")
    count = len(turns)
    unit = "line" if count == 1 else "lines"
    print(f"{count} {unit} · {len(wav) / rate:.2f}s · {gain:+.1f}dB")


def master(folder):
    """Keep the quiet drive signal separate from the mastered dialogue."""
    base = ["ffmpeg", "-hide_banner", "-nostdin", "-i", str(folder / "voice.wav")]
    effects = "aresample=96000,equalizer=f=190:t=q:w=0.9:g=0.8,equalizer=f=6200:t=q:w=1.3:g=-1,acompressor=threshold=0.07:ratio=2.15:attack=4:release=125:knee=3"
    analysis = subprocess.run(
        [
            *base,
            "-af",
            effects + ",loudnorm=I=-18:TP=-1.5:LRA=9:print_format=json",
            "-f",
            "null",
            "-",
        ],
        stderr=subprocess.PIPE,
        check=True,
    )
    report, _ = json.JSONDecoder().raw_decode(
        "{" + analysis.stderr.decode().rsplit("{", 1)[-1]
    )
    gain = round(-18 - float(report["input_i"]), 1)
    if not np.isfinite(gain):
        raise ValueError("Could not master narration")
    # Compensate limiter lookahead so the voice stays on the animation clock.
    filters = (
        effects
        + f",volume={gain}dB,alimiter=limit=0.79:level=false:attack=5:release=75:latency=true,aresample=24000"
    )
    subprocess.run(
        [
            *base,
            "-loglevel",
            "error",
            "-af",
            filters,
            "-c:a",
            "pcm_s24le",
            "-y",
            str(folder / "narration.wav"),
        ],
        check=True,
    )
    subprocess.run(
        [
            "ffmpeg",
            "-loglevel",
            "error",
            "-i",
            str(folder / "narration.wav"),
            "-c:a",
            "aac",
            "-b:a",
            "160k",
            "-y",
            str(folder / "narration.m4a"),
        ],
        check=True,
    )
    print(f"Mastered dialogue · {gain:+.1f}dB")


if __name__ == "__main__":
    record(Path(sys.argv[1]), Path(sys.argv[2]))
    master(Path(sys.argv[2]))
