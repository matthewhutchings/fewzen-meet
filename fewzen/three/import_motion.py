"""Extract a short local performance reference. No frames or audio are exported."""
import argparse
import json
import re
from pathlib import Path

import cv2 as cv
import mediapipe as mp
import numpy as np

ROOT = Path(__file__).resolve().parents[2] / ".fewzen-avatar"


def extract(path):
    vision = mp.tasks.vision
    options = vision.FaceLandmarkerOptions(
        base_options=mp.tasks.BaseOptions(model_asset_path=str(ROOT / "lab/face.task")),
        running_mode=vision.RunningMode.VIDEO,
        output_facial_transformation_matrixes=True,
        output_face_blendshapes=True,
    )
    video = cv.VideoCapture(str(path))
    fps = video.get(cv.CAP_PROP_FPS)
    if not video.isOpened() or not 5 <= fps <= 240:
        raise ValueError("Use a local single-speaker clip with a valid frame rate")
    samples = []
    try:
        with vision.FaceLandmarker.create_from_options(options) as detector:
            for index in range(int(60 * fps)):
                ok, frame = video.read()
                if not ok:
                    break
                if index and int(index * 30 / fps) == int((index - 1) * 30 / fps):
                    continue
                frame = cv.cvtColor(frame, cv.COLOR_BGR2RGB)
                image = mp.Image(image_format=mp.ImageFormat.SRGB, data=frame)
                t = index / fps
                result = detector.detect_for_video(image, round(t * 1000))
                if not result.face_landmarks:
                    continue
                matrix = result.facial_transformation_matrixes[0][:3, :3]
                angles = cv.RQDecomp3x3(matrix.astype(float))[0]
                values = {x.category_name: x.score for x in result.face_blendshapes[0]}
                samples.append([t, *angles, values["browInnerUp"],
                                values["browOuterUpLeft"] - values["browOuterUpRight"]])
    finally:
        video.release()
    if len(samples) < 10 or samples[-1][0] - samples[0][0] < 1:
        raise ValueError("Need at least a second of tracked motion")
    data = np.array(samples)
    if np.diff(data[:, 0]).max() > 0.3:
        raise ValueError("Tracking lost. Trim the footage to one continuous shot.")
    times = np.arange(data[0, 0], data[-1, 0], 1 / 30)
    curves = np.stack([np.interp(times, data[:, 0], col) for col in data.T[1:]], axis=1)
    curves[:, :3] = np.unwrap(np.radians(curves[:, :3]), axis=0)
    curves -= np.median(curves, axis=0)
    kernel = np.hanning(9)
    filtered = np.stack([np.convolve(np.pad(col, 4, mode="edge"), kernel / kernel.sum(), mode="valid")
                         for col in curves.T], axis=1)
    limits = np.array([0.15, 0.19, 0.14, 0.6, 0.5])
    return (limits * np.tanh(filtered / limits)).round(5)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("video", type=Path)
    parser.add_argument("name")
    args = parser.parse_args()
    if not re.fullmatch("[a-z][a-z0-9-]{0,47}", args.name) or args.name == "none":
        parser.error("Use a short lowercase name, optionally with digits and hyphens")
    if not args.video.is_file():
        parser.error("Select a local video")
    dest = ROOT / "three-test" / "gestures" / (args.name + ".json")
    dest.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    frames = extract(args.video)
    with dest.open("x") as output:
        json.dump(dict(fps=30, frames=frames.tolist()), output)
    print(dest, len(frames), "frames")
