"""Compare full-frame Relaxed conversation exports with identical timing and framing.

Produces physical measurements, not aesthetic ratings. The shirt threshold is
calibrated to the light room and green shirt in the original Relaxed scene.
"""

import argparse
import json
import subprocess
from pathlib import Path

import cv2
import numpy as np

from acting import dialogue
from oral import LipTracker


def measure_frame(img, tracker):
    if img.shape[:2] != (576, 1024):
        img = cv2.resize(img, (1024, 576), interpolation=cv2.INTER_AREA)
    p = tracker.mesh(img[:512, 256:768])
    if p is None:
        raise ValueError("Cannot locate the face in the centre of the frame")
    gray = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)
    x, y = np.round((p[33] + p[263]) * 0.5).astype(int)
    x += 256
    w = np.linalg.norm(p[263] - p[33])
    # Sample the crown relative to the eyes, away from the background.
    patch = gray[
        y - round(0.94 * w) : y - round(0.72 * w),
        x - round(0.38 * w) : x + round(0.38 * w),
    ]
    if not patch.size:
        raise ValueError("Crown outside the image")
    sharpness = cv2.Laplacian(patch, cv2.CV_32F).std()
    band = gray[472:494]
    left = band[:, 180:375] < 148
    right = band[:, 844:649:-1] < 148
    both = left.any(axis=1) & right.any(axis=1)
    if both.sum() < len(band) // 2:
        raise ValueError("Cannot track both shirt edges. Use the default Relaxed room.")
    centre = np.median(
        (left[both].argmax(axis=1) + 180 + 844 - right[both].argmax(axis=1)) * 0.5
    )
    texture = np.abs(np.diff(gray[-14:, 353:672].astype("f"), axis=0)).mean()
    brows = np.mean([p[33, 1] - p[105, 1], p[263, 1] - p[334, 1]])
    eye = np.mean([p[145, 1] - p[159, 1], p[374, 1] - p[386, 1]])
    gaze = np.mean(
        [p[468, 0] - np.mean(p[[33, 133], 0]), p[473, 0] - np.mean(p[[263, 362], 0])]
    )
    return sharpness, centre, texture, brows, eye, gaze, p[14, 1] - p[13, 1]


def summarise(rows, fps, turns):
    sharp, x, texture, brow, eye, gaze, jaw = np.asarray(rows, dtype=float).T
    t = np.arange(len(rows)) / fps
    duration = len(rows) / fps
    # Validate the same turn format as the renderer. Allow frame rounding.
    _, spans, _ = dialogue(np.zeros(round(16000 * (duration + 0.5 / fps)), "f"), turns)
    speaking = np.zeros(len(t), bool)
    for _, reply, end, _ in spans:
        speaking |= (t + 1e-4 >= reply) & (t + 1e-4 < end)
    # Centre the windows on the same timestamps for 25 and 30 fps video.
    markers = sorted(
        {
            at
            for _, reply, end, _ in spans
            for at in (reply, end)
            if 0 < at <= t[-1]
            and speaking[np.searchsorted(t, at - 1e-4)]
            != speaking[np.searchsorted(t, at - 1e-4) - 1]
        }
    )
    if not len(markers) or not (eye > 5).any():
        raise ValueError("Need both listening and speaking frames, and visible eyes")
    steps = []
    for at in markers:
        before, after = [
            np.median(sharp[(t >= at + low) & (t < at + high)])
            for low, high in [(-0.36, 0), (0, 0.36)]
        ]
        steps.append(
            100 * (1 - min(before, after) / max(before, after))
            if max(before, after)
            else 0.0
        )

    def travel(values):
        return np.ptp(np.percentile(values, [5, 95]))

    return dict(
        frames=len(rows),
        fps=fps,
        medianSharpnessStepPct=np.median(steps),
        stepsPct=steps,
        listenSharpness=np.median(sharp[~speaking]),
        speakSharpness=np.median(sharp[speaking]),
        shoulderTravelPx=travel(x),
        bottomAdjacentRowContrast=np.median(texture),
        browRangePx=travel(brow),
        gazeRangePx=travel(gaze[eye > 5]),
        quietMouth=np.percentile(jaw[~speaking], 95),
        openMouth=np.percentile(jaw[speaking], 95),
    )


def measure(path, turns, tracker):
    cap = cv2.VideoCapture(str(path))
    try:
        fps = cap.get(cv2.CAP_PROP_FPS)
        count = int(cap.get(cv2.CAP_PROP_FRAME_COUNT))
        if (
            not fps
            or count <= 0
            or cap.get(cv2.CAP_PROP_FRAME_WIDTH) * 9
            != cap.get(cv2.CAP_PROP_FRAME_HEIGHT) * 16
        ):
            raise ValueError(f"Expected a 16:9 recording at {path}")
        rows = []
        for i in range(count):
            ok, img = cap.read()
            if not ok:
                raise ValueError(f"Missing frame {i} of {path}")
            rows.append(measure_frame(img, tracker))
    finally:
        cap.release()
    result = summarise(rows, fps, turns)
    result["audioHash"] = subprocess.check_output(
        [
            "ffmpeg",
            "-v",
            "error",
            "-i",
            str(path),
            "-map",
            "0:a:0",
            "-c:a",
            "copy",
            "-f",
            "hash",
            "-hash",
            "sha256",
            "-",
        ],
        text=True,
    ).strip()
    return result


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("turns", type=Path)
    parser.add_argument("movies", nargs="+", type=Path)
    args = parser.parse_args()
    timing = json.loads(args.turns.read_text())
    tracker = LipTracker()
    results = {str(m): measure(m, timing, tracker) for m in args.movies}
    print(json.dumps(results, indent=2, allow_nan=False))
