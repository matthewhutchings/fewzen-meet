"""Screen speech quality with UTMOS22 strong, separately from timing and ASR."""

import argparse
from pathlib import Path
import json

import numpy as np
import onnxruntime as ort
from scipy.signal import resample_poly
import soundfile as sf

lab = Path(__file__).resolve().parents[2] / ".fewzen-avatar/lab"


def predict(paths):
    opts = ort.SessionOptions()
    opts.intra_op_num_threads = 4
    model = ort.InferenceSession(
        str(lab / "mos/utmos22_strong.onnx"), opts, providers=["CPUExecutionProvider"]
    )
    for path in paths:
        a, hz = sf.read(path, dtype="float32", always_2d=True)
        wave = resample_poly(a.mean(axis=1), 16000, hz)
        result = model.run(None, {"wave": wave[None]})[0]
        yield path, round(float(result.item()), 3)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("files", type=Path, nargs="*")
    args = parser.parse_args()
    if args.files:
        for f, value in predict(args.files):
            print(f.name, value, flush=True)
    else:
        report = json.loads((lab / "results.json").read_text())
        table = {}
        for voice in report["results"]:
            key = voice["key"]
            paths = [
                lab / f"samples/{key}-{i}.wav" for i in range(len(report["texts"]))
            ]
            scores = [score for _, score in predict(paths)]
            table[key] = dict(trials=scores, mean=round(float(np.mean(scores)), 2))
            print(key, table[key], flush=True)
        (lab / "speech_quality.json").write_text(json.dumps(table, indent=2))
