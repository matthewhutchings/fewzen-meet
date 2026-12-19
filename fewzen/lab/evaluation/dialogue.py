"""Local A/V timing and motion checks for chest-up, full-length conversations."""

import argparse
import json
from pathlib import Path
import subprocess

import cv2
import numpy as np

from acting import dialogue
import sync_check
from flashhead.check_contacts import count_seals
from oral import LipTracker


def analyse(path, turns, net):
    # Use exactly the same crop in camera space for both renderers. The face
    # is projected at height / 700. No timeline warps or landmark alignment.
    raw = subprocess.check_output(
        [
            "ffmpeg",
            "-v",
            "error",
            "-i",
            str(path),
            "-map",
            "0:a:0",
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
    _, spans, _ = dialogue(audio, turns)
    cap = cv2.VideoCapture(str(path))
    fps = cap.get(cv2.CAP_PROP_FPS)
    if not cap.isOpened() or not np.isfinite(fps) or fps < 25:
        cap.release()
        raise ValueError("Expected a readable video with at least 25 fps")
    tracker = LipTracker()
    frames, rows = [], []
    index = 0
    try:
        while True:
            ok, img = cap.read()
            if not ok:
                break
            index += 1
            if round(len(frames) * fps / 25) != index - 1:
                continue
            h, w = img.shape[:2]
            if index == 1 and abs(w / h - 16 / 9) > 0.01:
                raise ValueError("Expected a 16:9 upper body recording")
            scale = h / 700
            affine = np.array(
                [[scale, 0, w / 2 - 256 * scale], [0, scale, -5 * scale]], dtype="f"
            )
            face = cv2.warpAffine(
                img, affine, (512, 512), flags=cv2.INTER_LINEAR | cv2.WARP_INVERSE_MAP
            )
            frames.append(cv2.resize(face[112:438, 93:419], (224, 224)))
            p = tracker.mesh(face)
            if p is None:
                raise ValueError(f"No landmarks on frame {index}")
            gray = cv2.cvtColor(face, cv2.COLOR_BGR2GRAY)
            eye = np.mean(p[[159, 386, 145, 374]], axis=0)
            x, y = eye.round().astype(int)
            crown = gray[y - 124 : y - 94, x - 44 : x + 44]
            eyes = gray[y - 31 : y + 18, x - 86 : x + 86]
            row = [
                p[14, 1] - p[13, 1],
                np.mean(p[[145, 374], 1] - p[[159, 386], 1]),
                np.mean(p[[33, 263], 1] - p[[105, 334], 1]),
                cv2.Laplacian(crown, cv2.CV_32F).std(),
                cv2.Laplacian(eyes, cv2.CV_32F).std(),
                p[1, 0],
                p[1, 1],
                p[291, 0] - p[61, 0],
            ]
            rows.append(row)
    finally:
        cap.release()
    if not rows or len(rows) < round(spans[-1][2] * 25) - 1:
        raise ValueError("The video does not cover the reply windows")
    x = np.array(rows, dtype=float)
    speaking = np.zeros(len(x), bool)
    timing = []
    for turn, (_, start, end, _) in zip(turns, spans, strict=True):
        i, j = round(start * 25), round(end * 25)
        speaking[i:j] = True
        if j - i < 41:
            continue
        v, a = sync_check.encode(net, frames[i:j], audio[i * 640 : j * 640])
        item = sync_check.measure(v, a)
        item["controlMs"] = [
            sync_check.measure(v.roll(s, 0), a)["lip_delay_ms"] for s in (-5, 5)
        ]
        item["seals"] = count_seals(x[i:j, 0].tolist(), turn.get("phones", []))
        timing.append(item)
    out = {"sampledFrames": len(x), "replies": timing}
    for key, selection in [("listen", ~speaking), ("speak", speaking)]:
        if not selection.any():
            continue
        gap, eye, brow, crown, detail, nx, ny, width = x[selection].T

        def span(a):
            return round(float(np.ptp(np.percentile(a, [5, 95]))), 2)

        out[key] = dict(
            hairDetail=np.median(crown),
            eyeDetail=np.median(detail[eye > 6]) if (eye > 6).any() else None,
            lipGap95=np.percentile(gap, 95),
            mouthWidth=span(width),
            noseX=span(nx),
            noseY=span(ny),
            brows=span(brow),
            eyeGap=span(eye),
        )
    return out


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("turns", type=Path)
    parser.add_argument("movies", nargs="+", type=Path)
    args = parser.parse_args()
    turns = json.loads(args.turns.read_text())
    net = sync_check.model()
    report = {f.name: analyse(f, turns, net) for f in args.movies}
    print(json.dumps(report, indent=2, allow_nan=False))
