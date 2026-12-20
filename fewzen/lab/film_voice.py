"""Record local film dialogue and map mouth cues to the final speech clock."""

import hashlib
import json
import re
import subprocess
import sys
from zipfile import BadZipFile
from pathlib import Path
import numpy as np
from voices import Kokoro, rate, voices
from matthew import LANGUAGES
import delivery

EMOTIONS = ("neutral", "curiosity", "concern", "confidence", "amusement")
CUES = ("promise", "question", "explain", "example", "assure", "invite")


def validate(script):
    lang = script.get("language", "en")
    if not isinstance(lang, str) or lang not in LANGUAGES:
        raise ValueError("Choose a language from " + ", ".join(LANGUAGES))
    if lang != "en" and script.get("voice") != "matthew":
        raise ValueError("Non-English film narration requires Matthew")
    if script.get("voice") not in (*voices, "matthew"):
        raise ValueError("Choose matthew or a local Kokoro voice")
    lines = script["lines"]
    limit = 2000 if script.get("engine") in ("3d", "neural") else 30
    if not 1 <= len(lines) <= limit:
        raise ValueError(f"Use 1 to {limit} short lines")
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


def narrate(script, engine, cache=None, sink=None):
    audio = []

    def append(samples):
        if sink is None:
            audio.append(samples)
        else:
            sink.write(samples.tobytes())

    pos = round(rate * 0.34)
    append(np.zeros(pos, "f"))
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
        speech = script.get("speech") or {}
        vox = speech.get("generator") == "voxcpm2"
        selection = None
        if vox:
            options.setdefault("seed", (418 + i * 7919) % 2**32)
            options["instruction"] = delivery.direction(
                speech["delivery"], dict(item, emotion=emotion), speech["emotion"]
            )
        key = json.dumps([speech, vars(engine).get("digest"), vars(engine).get("clock_version"), i, spoken, script["voice"], script.get("language"), item["pace"], options])
        direct = False
        part = cache / (hashlib.sha256(key.encode()).hexdigest() + ".npz") if cache else None
        if part and part.exists():
            try:
                with np.load(part, allow_pickle=False) as data:
                    if vox:
                        selection = json.loads(str(data["selection"]))
                    direct = bool(data["direct"])
                    wav, phones = data["wav"], json.loads(str(data["phones"]))
            except (BadZipFile, ValueError, KeyError, EOFError):
                part.unlink()
        if not part or not part.exists():
            wav, phones = engine.speak(spoken, script["voice"], item["pace"], **options)
            if vox:
                selection = engine.selection
            direct = getattr(engine, "direct_timing", False) is True
        wav = np.array(wav, dtype="f", copy=True)
        if (
            len(wav) < rate // 4
            or not np.isfinite(wav).all()
            or abs(wav).max() <= 0.009
        ):
            raise ValueError(f"Bad synthesis on line {i + 1}")
        if part and not part.exists():
            tmp = part.with_suffix(".tmp.npz")
            np.savez(tmp, wav=wav, phones=json.dumps(phones), direct=direct, selection=json.dumps(selection))
            tmp.replace(part)
        # Only taper the trimmed silence. Preserve the model's phone clock.
        fade = np.linspace(0, 1, 96)
        wav[:96] *= fade
        wav[-96:] *= fade[::-1]
        end = pos + len(wav)
        turns.append(
            dict(
                **({"selection": selection, "pauses": delivery.pauses(wav)} if vox else {}),
                start=pos / rate,
                reply=pos / rate,
                end=end / rate,
                phones=phones,
                **({"phoneClock":"ctc"} if direct else {}),
                cue=item["cue"],
                emotion=emotion,
                expression=item.get("expression", "neutral"),
                line=item["line"],
            )
        )
        append(wav)
        # Both trimmers retain up to 125ms at the end, 45ms at the start.
        trailing = len(wav) - 1 - np.flatnonzero(np.abs(wav) > 0.009)[-1]
        gap = max(
            0,
            round(item["pause"] * rate / 1000)
            - trailing
            - (round(0.045 * rate) if i < len(script["lines"]) - 1 else 0),
        )
        pos = end + gap
        append(np.zeros(gap, "f"))
    # Round up to a whole 30 fps frame, without changing the duration of speech.
    append(np.zeros(-pos % (rate // 30), "f"))
    return (np.concatenate(audio) if sink is None else None), turns


def record(source, out, engine=None):
    script = json.loads(source.read_text())
    validate(script)
    if engine is not None:
        if script["voice"] != "matthew":
            raise ValueError("Unexpected queue voice")
    elif script["voice"] == "matthew":
        from matthew import Matthew

        engine = Matthew(script.get("language", "en"), direct=script.get("engine") in ("3d", "neural"), speech=script.get("speech"))
    else:
        engine = Kokoro()
    cache = out / ".speech" if script.get("engine") in ("3d", "neural") else None
    if cache:
        cache.mkdir(parents=True, exist_ok=True)
        # Write one line at a time. Both FFmpeg passes read the same file.
        pcm = cache / "track.f32le"
        with pcm.open("wb") as sink:
            _, turns = narrate(script, engine, cache, sink)
        length = pcm.stat().st_size // 4
        payload = None
    else:
        wav, turns = narrate(script, engine)
        length = len(wav)
        payload = wav.tobytes()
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
        str(pcm) if cache else "-",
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
        input=payload,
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
        input=payload,
        check=True,
    )
    if cache:
        pcm.unlink()
    (out / "timing.json").write_text(json.dumps(turns, ensure_ascii=False, indent=2))
    (out / "script.txt").write_text("\n\n".join(t["line"] for t in turns) + "\n")
    count = len(turns)
    unit = "line" if count == 1 else "lines"
    print(f"{count} {unit} · {length / rate:.2f}s · {gain:+.1f}dB")


def master(folder, profile="standard"):
    """Keep the quiet drive signal separate from the mastered dialogue."""
    base = ["ffmpeg", "-hide_banner", "-nostdin", "-i", str(folder / "voice.wav")]
    effects = "aresample=96000,equalizer=f=190:t=q:w=0.9:g=0.8,equalizer=f=6200:t=q:w=1.3:g=-1,acompressor=threshold=0.07:ratio=2.15:attack=4:release=125:knee=3"
    if profile == "studio":
        # The drive track is already high-passed. Trim low mids, lift presence
        # and attenuate strong sibilants before gentle level control.
        effects = (
            "aresample=96000,"
            "equalizer=f=310:t=q:w=0.9:g=-1.6,"
            "equalizer=f=3150:t=q:w=0.8:g=1.8,"
            "adynamicequalizer=mode=cutabove:dfrequency=6600:dqfactor=1.6:"
            "tfrequency=6600:tqfactor=1.4:threshold=0.035:ratio=2:range=4:attack=2:release=65,"
            "acompressor=threshold=0.08:ratio=1.8:attack=12:release=115:knee=3"
        )
    elif profile == "warm":
        effects = (
            "aresample=96000,"
            "equalizer=f=175:t=q:w=0.82:g=2.9,"
            "equalizer=f=360:t=q:w=1:g=0.7,"
            "equalizer=f=3100:t=q:w=0.95:g=-2.4,"
            "equalizer=f=6300:t=q:w=1.3:g=-1.5,"
            "acompressor=threshold=0.1:ratio=1.65:attack=12:release=110:knee=3"
        )
    elif profile != "standard":
        raise ValueError("Unknown mastering profile")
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
    master(Path(sys.argv[2]), json.loads(Path(sys.argv[1]).read_text()).get("mastering", "standard"))
