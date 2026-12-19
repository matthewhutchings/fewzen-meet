"""Local A/V timing diagnostic for the three centred, 16:9 Fewzen portraits.

Uses the pretrained SyncNet v2 embeddings from J. S. Chung and A. Zisserman,
"Out of time: automated lip sync in the wild" (ACCV Workshops, 2016).
These fixed-crop, equal-overlap results are for paired comparisons only.
"""

import argparse
import json
from pathlib import Path
import subprocess
import sys

import cv2
import numpy as np
import torch
import python_speech_features

root = Path(__file__).resolve().parents[2] / ".fewzen-avatar" / "syncnet"
sys.path.insert(0, str(root))
from SyncNetModel import S


def model():
    torch.set_num_threads(5)
    net = S()
    net.load_state_dict(
        torch.load(root / "syncnet_v2.model", map_location="cpu", weights_only=True)
    )
    return net.eval()


@torch.inference_mode()
def embeddings(net, path, size=326):
    # One fixed crop for every render in a comparison. Never use TTS timings.
    raw = subprocess.check_output(
        [
            "ffmpeg",
            "-loglevel",
            "error",
            "-i",
            str(path),
            "-vn",
            "-ar",
            "16000",
            "-ac",
            "1",
            "-f",
            "s16le",
            "-",
        ]
    )
    audio = np.frombuffer(raw, dtype="<i2")
    cap = cv2.VideoCapture(str(path))
    if not cap.isOpened():
        raise ValueError(f"Cannot open {path}")
    fps = cap.get(cv2.CAP_PROP_FPS)
    frames = []
    idx = 0
    while True:
        ok, im = cap.read()
        if not ok:
            break
        if im.shape[:2] != (576, 1024):
            raise ValueError("Expected 1024 x 576.")
        if round(len(frames) * fps / 25) == idx:
            crop = im[112 : 112 + size, 512 - size // 2 : 512 + size // 2]
            frames.append(cv2.resize(crop, (224, 224)))
        idx += 1
    cap.release()
    return encode(net, frames, audio)


@torch.inference_mode()
def encode(net, frames, audio):
    """Compare 25 Hz face crops against the corresponding 16 kHz PCM."""
    features = python_speech_features.mfcc(audio, 16000)
    f = torch.from_numpy(features.T.copy()).float()[None, None]
    count = min(len(frames), len(audio) // 640) - 5
    if count < 36:
        raise ValueError("Use a clip longer than 1.65 seconds.")
    v = torch.from_numpy(np.stack(frames)).permute(3, 0, 1, 2).float()
    visual, sound = [], []
    for start in range(0, count, 20):
        group = range(start, min(count, start + 20))
        visual.append(net.forward_lip(torch.stack([v[:, j : j + 5] for j in group])))
        sound.append(
            net.forward_aud(torch.cat([f[:, :, :, j * 4 : j * 4 + 20] for j in group]))
        )
    return torch.cat(visual), torch.cat(sound)


def measure(v, a):
    # Compare identical video windows for every candidate lag. A positive shift
    # means mouth movement trails the corresponding sound in the input.
    width = min(15, (len(v) - 26) // 2)
    shifts = torch.arange(-width, width + 1)
    frames = torch.arange(width, len(v) - width)
    d = torch.linalg.vector_norm(v[frames, None] - a[frames[:, None] - shifts], dim=-1)
    scores = d.mean(dim=0)
    best = int(scores.argmin())
    result = dict(
        lip_delay_ms=int(shifts[best]) * 40,
        margin=round((scores.median() - scores[best]).item(), 2),
        distance=round(scores[best].item(), 2),
        at_zero=round(scores[width].item(), 2),
    )
    if len(frames) > 75:
        result["window_ms"] = [
            int(shifts[w.mean(dim=0).argmin()]) * 40
            for w in d.split(50)
            if len(w) >= 30
        ]
    return result


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("files", nargs="+", type=Path)
    parser.add_argument("--controls", action="store_true")
    parser.add_argument("--size", type=int, default=326)
    args = parser.parse_args()
    net = model()
    for path in args.files:
        v, a = embeddings(net, path, args.size)
        scores = measure(v, a)
        if args.controls:
            for shift in [-5, 5]:
                scores[f"with_{shift * 40}ms_added"] = measure(v.roll(shift, 0), a)[
                    "lip_delay_ms"
                ]
        print(path.name, json.dumps(scores), flush=True)
