"""Transcribe playback and microphone independently, using the local English model."""

from pathlib import Path
import json
import subprocess
import sys
import os
import numpy as np
from faster_whisper import WhisperModel

os.umask(0o077)
folder = Path(sys.argv[1])
model = WhisperModel(
    str(Path(__file__).resolve().parents[2] / ".fewzen-avatar/whisper"),
    device="cpu",
    compute_type="int8",
    cpu_threads=4,
    local_files_only=True,
)
rows = []


def add_turn(words, offset, speaker):
    text = "".join(w.word if hasattr(w, "word") else w.text for w in words).strip()
    if text:
        rows.append(
            dict(
                start=round(offset + words[0].start, 3),
                end=round(offset + words[-1].end, 3),
                speaker=speaker,
                text=text,
            )
        )


for channel, speaker in enumerate(["You", "Matthew"]):
    cmd = [
        "ffmpeg",
        "-nostdin",
        "-v",
        "error",
        "-i",
        str(folder / "source.webm"),
        "-vn",
        "-af",
        f"pan=mono|c0=c{channel}",
        "-ar",
        "16000",
        "-f",
        "f32le",
        "-",
    ]
    with subprocess.Popen(cmd, stdout=subprocess.PIPE) as decoder:
        offset = 0
        while raw := decoder.stdout.read(16000 * 4 * 120):
            wave = np.frombuffer(raw, dtype="<f4")
            if np.max(np.abs(wave)) > 0.005:
                segments, _ = model.transcribe(
                    wave,
                    language="en",
                    hotwords="Fewzen, Matthew",
                    vad_parameters={"min_silence_duration_ms": 600, "speech_pad_ms": 180},
                    beam_size=3,
                    vad_filter=True,
                    condition_on_previous_text=False,
                    word_timestamps=True,
                )
                for seg in segments:
                    # Whisper can join several VAD regions into a single segment.
                    # Word times are mapped back onto the original channel clock.
                    group = []
                    for word in seg.words or [seg]:
                        if group and word.start - group[-1].end >= 0.85:
                            add_turn(group, offset, speaker)
                            group = []
                        group.append(word)
                    add_turn(group, offset, speaker)
            offset += len(wave) / 16000
    if decoder.returncode:
        raise RuntimeError("Audio extraction failed")
rows.sort(key=lambda r: r["start"])
(folder / "transcript.json").write_text(json.dumps(rows, ensure_ascii=False))
(folder / "transcript.txt").write_text(
    "".join(
        f"[{int(r['start']) // 60:02d}:{int(r['start']) % 60:02d}] {r['speaker']} — {r['text']}\n"
        for r in rows
    )
)
