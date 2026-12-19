"""Local MLX streaming voice. Protocol output uses stdout exclusively."""

import base64, contextlib, json, sys, time
from pathlib import Path
import numpy as np

lab = Path(__file__).resolve().parents[2] / ".fewzen-avatar/lab"
with contextlib.redirect_stdout(sys.stderr):
    from mlx_audio.tts.utils import load_model
    import mlx.core as mx

    model = load_model(str(lab / "qwen"))
for line in sys.stdin:
    try:
        t = time.perf_counter()
        with contextlib.redirect_stdout(sys.stderr):
            mx.random.seed(123)
            for chunk in model.generate(
                text=json.loads(line)["text"],
                voice="aiden",
                lang_code="english",
                stream=True,
                streaming_interval=0.4,
                max_tokens=400,
                temperature=0.9,
            ):
                audio = np.array(chunk.audio, dtype="<f4").tobytes()
                print(
                    json.dumps(
                        dict(
                            audio=base64.b64encode(audio).decode(),
                            phones=[],
                            ms=round((time.perf_counter() - t) * 1000),
                        )
                    ),
                    file=sys.__stdout__,
                    flush=True,
                )
        print('{"end":true}', flush=True)
    except Exception:
        print('{"error":"speech"}', flush=True)
