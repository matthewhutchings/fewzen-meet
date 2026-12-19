"""Measure a stable neural lead before composition, keeping the original audio clock."""

from pathlib import Path
import json
import subprocess
import sys

import numpy as np


def measure(folder):
    sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "lab"))
    import sync_check

    def decode(name, *args):
        return subprocess.check_output(
            ["ffmpeg", "-v", "error", "-i", str(folder / name), "-t", "10", *args, "-"]
        )

    # Fixed crop for the registered 640px Business portrait, before any camera move.
    audio = np.frombuffer(
        decode("narration.wav", "-ar", "16000", "-ac", "1", "-f", "s16le"), "<i2"
    )
    if len(audio) < 64000:
        return {"hold": 0}
    video = np.frombuffer(
        decode(
            "portrait.mp4",
            "-an",
            "-vf",
            "setpts=PTS-STARTPTS,crop=476:476:82:112,scale=224:224",
            "-pix_fmt",
            "bgr24",
            "-f",
            "rawvideo",
        ),
        np.uint8,
    ).reshape(-1, 224, 224, 3)
    v, a = sync_check.encode(sync_check.model(), video, audio)
    score = sync_check.measure(v, a)
    lag = score["lip_delay_ms"]
    control = sync_check.measure(v.roll(5, 0), a)["lip_delay_ms"]
    windows = score.get("window_ms", [])
    if not windows and len(v) >= 90:
        windows = [
            sync_check.measure(x, y)["lip_delay_ms"]
            for x, y in zip(v.chunk(2), a.chunk(2))
        ]
        score["window_ms"] = windows
    stable = (
        lag in (-40, -80, -120)
        and score["margin"] >= 4
        and score["at_zero"] - score["distance"] > 0.5
        and control - lag == 200
        and len(windows) >= 2
        and all(abs(x - lag) <= 40 for x in windows)
    )
    return {**score, "control_ms": control, "hold": -lag // 40 if stable else 0}


if __name__ == "__main__":
    folder = Path(sys.argv[1])
    try:
        result = measure(folder)
    except (ImportError, FileNotFoundError):
        result = {"hold": 0, "reason": "SyncNet unavailable"}
    (folder / "alignment.json").write_text(json.dumps(result))
    print("Neural alignment", result)
