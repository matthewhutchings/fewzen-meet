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
                    beam_size=3,
                    vad_filter=True,
                    condition_on_previous_text=False,
                    word_timestamps=True,
                )
                for seg in segments:
                    if seg.text.strip():
                        rows.append(
                            dict(
                                start=round(offset + seg.start, 3),
                                end=round(offset + seg.end, 3),
                                speaker=speaker,
                                text=seg.text.strip(),
                            )
                        )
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
