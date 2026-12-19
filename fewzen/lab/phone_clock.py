"""Local English CTC phone centres measured on the final, paced Matthew audio."""

from pathlib import Path
import numpy as np

MODEL = Path(__file__).resolve().parents[2] / ".fewzen-avatar/matthew/phones.onnx"
# Index order of the pinned TIMIT phoneme model. Delimiters and CTC blanks
# carry no pose. Expand diphthongs into a transition on the same clock.
LABELS = "| ɑ æ ə aʊ aɪ b ʧ d ð ɾ ɛ ɝ eɪ f g _ h ɪ i ʤ k l m n ŋ oʊ ɔɪ p ɹ s ʃ t θ ʊ u v w j z".split()


def boundaries(ids, duration):
    centers = []
    start = 0
    for end in range(1, len(ids) + 1):
        if end < len(ids) and ids[start] == ids[end]:
            continue
        index = int(ids[start])
        if 0 < index < len(LABELS) and index != 16:
            centers.append(((start + end - 1) * 0.01 + 0.0125, LABELS[index]))
        start = end
    if not centers:
        return []
    result = []
    for i, (at, name) in enumerate(centers):
        prev = centers[i - 1][0] if i else 0
        following = centers[i + 1][0] if i + 1 < len(centers) else duration
        lo = (at + prev) / 2 if i and at - prev < 0.24 else max(0, at - 0.068)
        hi = (
            (at + following) / 2
            if i + 1 < len(centers) and following - at < 0.24
            else min(duration, at + 0.085)
        )
        if not result or lo > result[-1][1] + 0.001:
            result.append([" ", round(lo, 5)])
        for j, phone in enumerate(name, 1):
            result.append([phone, round(lo + (hi - lo) * j / len(name), 5)])
    if result[-1][1] < round(duration, 5):
        result.append([" ", round(duration, 5)])
    return result


class PhoneClock:
    def __init__(self):
        import onnxruntime as ort

        options = ort.SessionOptions()
        options.intra_op_num_threads = 4
        self.model = ort.InferenceSession(
            str(MODEL), options, providers=["CPUExecutionProvider"]
        )

    def measure(self, wave, rate=24000):
        from scipy.signal import resample_poly
        from math import gcd

        factor = gcd(rate, 16000)
        pcm = resample_poly(wave, 16000 // factor, rate // factor).astype("f")
        if len(pcm) < 400 or np.max(np.abs(pcm)) < 0.001:
            return []
        pcm = (pcm - pcm.mean()) / (pcm.std() + 1e-6)
        logits = self.model.run(None, {"input_values": pcm[None]})[0][0]
        return boundaries(logits.argmax(axis=1), len(wave) / rate)
