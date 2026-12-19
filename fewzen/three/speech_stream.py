"""Stream Matthew PCM to the local 3D stage. No narration cache or film queue."""
import base64
import json
from pathlib import Path
import sys
import time

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "lab"))
wire = sys.stdout
sys.stdout = sys.stderr
from matthew import Matthew, LOCAL, DEFAULT_SEED
import mlx.core as mx
import numpy as np
from mlx_audio.tts.utils import load_model


def send(**values):
    print(json.dumps(values), file=wire, flush=True)


speaker = Matthew()
model = load_model(str(LOCAL / "qwen-base"))
voice = dict(
    ref_text=speaker.transcript, ref_audio=str(speaker.path),
    lang_code="english", temperature=.72, stream=True, streaming_interval=.16, verbose=False,
)
if "--warm" in sys.argv:
    # Prime the reference cache and Metal kernels without playing or logging the prompt.
    for chunk in model.generate(text="Hi.", max_tokens=16, **voice):
        mx.eval(chunk.audio)
send(ready=True, rate=model.sample_rate)
for line in sys.stdin:
    try:
        text = json.loads(line)["text"].strip()
        if not 0 < len(text) <= 210:
            raise ValueError("Use a short line")
        mx.random.seed(DEFAULT_SEED)
        started = time.monotonic()
        total = 0
        for chunk in model.generate(
            text=text, max_tokens=min(512, 60+2*len(text)), **voice,
        ):
            samples = np.asarray(chunk.audio, dtype="f").ravel()
            if not len(samples):
                continue
            if not np.isfinite(samples).all():
                raise ValueError("Invalid audio")
            total += len(samples)
            send(pcm=base64.b64encode(samples.astype("<f4").tobytes()).decode(),
                 elapsed=round(time.monotonic()-started,4), seconds=total/model.sample_rate)
        send(end=True, seconds=total/model.sample_rate)
    except Exception as exc:
        print(exc, file=sys.stderr)
        send(error="Matthew generation failed")
