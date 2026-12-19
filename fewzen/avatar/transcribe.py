"""Decode a bounded browser recording in memory, with offline English Whisper."""

import io
import sys
from pathlib import Path

from faster_whisper import WhisperModel
from faster_whisper.audio import decode_audio

model = WhisperModel(
    str(Path(__file__).resolve().parents[2] / ".fewzen-avatar/whisper"),
    device="cpu",
    compute_type="int8",
    cpu_threads=4,
    local_files_only=True,
)
audio = decode_audio(io.BytesIO(sys.stdin.buffer.read()))
segments, _ = model.transcribe(
    audio[: 16000 * 45], language="en", beam_size=2, vad_filter=True
)
print(" ".join(s.text.strip() for s in segments))
