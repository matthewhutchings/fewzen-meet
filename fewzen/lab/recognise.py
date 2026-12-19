"""Keep Whisper hot between short local microphone turns."""

import base64, io, json, sys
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
for line in sys.stdin:
    try:
        wave = decode_audio(io.BytesIO(base64.b64decode(json.loads(line)["audio"])))
        segments, _ = model.transcribe(
            wave[: 16000 * 45], language="en", beam_size=2, vad_filter=True
        )
        print(json.dumps({"text": " ".join(s.text.strip() for s in segments)}))
        print('{"end":true}', flush=True)
    except Exception:
        print('{"error":"transcription"}', flush=True)
