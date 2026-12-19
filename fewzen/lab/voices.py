"""Local synthesis with per-phoneme durations from Kokoro's own duration predictor."""

from pathlib import Path
import base64
import json
import sys
import time

import numpy as np

lab = Path(__file__).resolve().parents[2] / ".fewzen-avatar/lab"
rate = 24000
voices = {
    "george": "bm_george",
    "daniel": "bm_daniel",
    "fable": "bm_fable",
    "lewis": "bm_lewis",
    "bella": "af_bella",
}


class Kokoro:
    def __init__(self):
        import onnx
        import onnxruntime as ort
        from kokoro_onnx.tokenizer import Tokenizer

        self.tokenizer = Tokenizer()
        model = onnx.load(lab / "kokoro/model_quantized.onnx")
        # Expose the model's existing integer frame counts without changing inference.
        model.graph.output.append(
            onnx.helper.make_tensor_value_info(
                "/encoder/Cast_output_0", onnx.TensorProto.INT64, [1, None]
            )
        )
        options = ort.SessionOptions()
        options.intra_op_num_threads = 4
        self.session = ort.InferenceSession(
            model.SerializeToString(), options, providers=["CPUExecutionProvider"]
        )
        self.styles = {
            k: np.fromfile(lab / f"kokoro/{name}.bin", dtype=np.float32).reshape(
                -1, 256
            )
            for k, name in voices.items()
        }

    def speak(self, text, voice, speed=1.0, *, lang=None):
        phon = self.tokenizer.phonemize(
            text, lang or ("en-us" if voice == "bella" else "en-gb")
        )
        ids = self.tokenizer.tokenize(phon)
        if not ids:
            raise ValueError("Empty phrase")
        style = self.styles[voice][min(509, len(ids) - 1)]
        wave, durations = self.session.run(
            None,
            {
                "input_ids": np.array([[0, *ids, 0]], dtype=np.int64),
                "style": style[None],
                "speed": np.array([speed], dtype=np.float32),
            },
        )
        wave = wave.flatten()
        durations = durations.flatten()
        assert len(durations) == len(phon) + 2
        ends = np.cumsum(durations) * len(wave) / durations.sum() / rate
        # Trim model padding while retaining 45 ms for initial consonants.
        active = np.flatnonzero(abs(wave) > 0.009)
        if not len(active):
            raise ValueError("Silent synthesis")
        start = max(0, int(active[0]) - 1080)
        wave = wave[start : int(active[-1]) + 3000]
        ends = np.clip(ends - start / rate, 0, len(wave) / rate)
        return wave, [[p, round(float(t), 5)] for p, t in zip(" " + phon + " ", ends)]


def phrases(text):
    import re

    for sentence in re.split(r"(?<=[.!?;])\s+", text.strip()):
        while len(sentence) > 115:
            cut = sentence.rfind(" ", 0, 116)
            if cut < 1:
                cut = 115
            yield sentence[:cut]
            sentence = sentence[cut:].strip()
        if sentence:
            yield sentence


if __name__ == "__main__":
    engine = Kokoro()
    for line in sys.stdin:
        try:
            req = json.loads(line)
            t = time.perf_counter()
            parts = list(phrases(req["text"]))
            for index, phrase in enumerate(parts):
                samples, phones = engine.speak(
                    phrase, req["voice"], req.get("speed", 1)
                )
                print(
                    json.dumps(
                        dict(
                            audio=base64.b64encode(
                                samples.astype("<f4").tobytes()
                            ).decode(),
                            phones=phones,
                            # The head can prepare this entire phrase while the
                            # voice worker continues with the next sentence.
                            remaining=sum(len(s) for s in parts[index + 1 :]),
                            characters=len(phrase),
                            ms=round((time.perf_counter() - t) * 1000),
                        )
                    ),
                    flush=True,
                )
            print('{"end":true}', flush=True)
        except Exception as err:
            print(json.dumps({"error": str(err)}), flush=True)
