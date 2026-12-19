"""Benchmark DLP3D UniTalker locally and bake optional mouth weights for review."""

import argparse
import hashlib
import json
from pathlib import Path
import time
import numpy as np
import onnxruntime as ort
import soundfile as sf
from scipy.signal import resample_poly
from math import gcd

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("take", type=Path)
parser.add_argument("model", type=Path)
parser.add_argument("--coreml", action="store_true")
args = parser.parse_args()
if (
    hashlib.sha256(args.model.read_bytes()).hexdigest()
    != "2f446ccaa0d5e901472e7214cdccd2373619d9cc5542c42abba47b29fd1f3fce"
):
    raise ValueError("Expected DLP3D unitalker_v0.4.0_base.onnx")
opt = ort.SessionOptions()
opt.intra_op_num_threads = 4
providers = ["CPUExecutionProvider"]
if args.coreml:
    providers.insert(0, "CoreMLExecutionProvider")
model = ort.InferenceSession(str(args.model), opt, providers=providers)
audio, rate = sf.read(args.take / "narration.wav", dtype="float32", always_2d=True)
factor = gcd(rate, 16000)
pcm = resample_poly(audio.mean(1), 16000 // factor, rate // factor)


def infer(x):
    samples = ((x - x.mean()) / (x.std() + 1e-6)).astype("float32")
    frames = len(x) * 30 // 16000
    out = model.run(
        None,
        dict(
            audio=samples[None],
            emo_id=np.array([10], np.int32),
            time_steps=np.array([frames], np.int32),
        ),
    )[0][0]
    if out.shape != (frames, 51) or not np.isfinite(out).all():
        raise ValueError("Invalid UniTalker output")
    return out


for size in (8000, 16000, 32000):
    times = []
    for i in range(6):
        t = time.monotonic()
        infer(pcm[:size])
        times.append(round((time.monotonic() - t) * 1000, 1))
    print(model.get_providers(), size / 16000, "seconds", times, "ms")

# Retain only the jaw, lip and stretch channels. 1 s context either side.
rows = []
for offset in range(0, len(pcm), 96000):
    start = max(0, offset - 16000)
    block = pcm[start : offset + 112000]
    if len(block) < 8000:
        block = np.pad(block, (0, 8000 - len(block)))
    y = infer(block)
    i = (offset - start) * 30 // 16000
    for v in y[i : i + 180]:
        rows.append(
            [round(float(v[j]), 5) for j in (19, 20, 22, 21, 23, 26, 34, 40, 41)]
        )
(args.take / "unitalker.json").write_text(json.dumps(rows))
