"""Composite the local LivePortrait loops onto three 16:9 room sets."""

import subprocess
from pathlib import Path

import cv2
import numpy as np
import onnxruntime as ort

root = Path(__file__).resolve().parents[2]
cache = root / ".fewzen-avatar"
output = cache / "wide"
sets = [
    ("business", "Polished business headshot in modern office-1.png", 22),
    ("studio", "AI Consultant Portrait in Modern Studio-3.png", 0),
    ("relaxed", "Relaxed natural portrait in warm daylight-2.png", 103),
]


def matte(model, frame):
    rgb = frame[:, :, ::-1].astype(np.float32) / 127.5 - 1
    mask = model.run(None, {"input": rgb.transpose(2, 0, 1)[None]})[0][0, 0]
    return np.clip((mask - 0.04) / 0.92, 0, 1)


def composite(model, room, source, top, name):
    # Retain extra shirt below the square animation from the original photo.
    height = 576
    still = cv2.resize(
        source[top:],
        (512, round((1402 - top) * 512 / 1122)),
        interpolation=cv2.INTER_AREA,
    )
    body = still[: height + 36].copy()
    if len(body) < height + 36:
        body = cv2.copyMakeBorder(
            body, 0, height + 36 - len(body), 0, 0, cv2.BORDER_REPLICATE
        )
    blend = np.linspace(1, 0, 46, dtype=np.float32)[:, None, None]
    # Shoulders continue a few pixels beyond the source at the bottom.
    yy, xx = np.mgrid[0:height, 0:600].astype(np.float32)
    # The animation ends at the shoulders. Continue each sleeve's contour
    # below that seam and sample cloth from just inside the source edge.
    left, right, slope = {
        "business": (14, 506, 0.23),
        "studio": (23, 488, 0.52),
        "relaxed": (15, 504, 0.43),
    }[name]
    ymap = yy + 36
    depth = np.maximum(ymap - 490, 0)
    widen = slope * depth / (1 + 0.003 * depth)
    x = xx - 44
    distance = np.minimum(x - left, right - x) + widen
    sleeve = np.clip(distance + 0.5, 0, 1)
    transition = np.clip((ymap - 490) / 10, 0, 1)
    inset = np.maximum(0, 7 - np.minimum(x, 511 - x)) * transition
    xmap = np.clip(x + np.where(x < 256, 1, -1) * inset * 1.25, 0, 511).astype(
        np.float32
    )
    base = cv2.resize(room, (1024, height), interpolation=cv2.INTER_AREA)
    base = cv2.GaussianBlur(base, (0, 0), 3.3)

    def render(frame):
        mask = matte(model, frame)
        alpha = np.ones(body.shape[:2], np.float32)
        alpha[:512] = mask

        body[:466] = frame[:466]
        body[466:512] = frame[466:] * blend + still[466:512] * (1 - blend)
        clothing_and_face = cv2.remap(body, xmap, ymap, cv2.INTER_LINEAR)
        opacity = cv2.remap(alpha, xmap, ymap, cv2.INTER_LINEAR)
        opacity = opacity * (1 - transition) + sleeve * transition
        opacity = cv2.GaussianBlur(opacity, (0, 0), 0.7)[:, :, None]
        result = base.copy()
        result[:, 212:812] = clothing_and_face * opacity + base[:, 212:812] * (
            1 - opacity
        )
        return result

    return render


def main():
    output.mkdir(exist_ok=True, mode=0o700)
    opts = ort.SessionOptions()
    opts.intra_op_num_threads = 4
    model = ort.InferenceSession(
        str(cache / "models/modnet.onnx"), opts, providers=["CPUExecutionProvider"]
    )
    atlas = cv2.imread(str(Path(__file__).with_name("rooms.png")))
    for i, (name, file, top) in enumerate(sets):
        room = atlas[i * 384 + 3 : (i + 1) * 384 - 3]
        render = composite(model, room, cv2.imread(str(root / file)), top, name)
        for action in ("idle", "nod"):
            dest = output / f"{name}-{action}.mp4"
            temp = dest.with_suffix(".tmp.mp4")
            video = cv2.VideoCapture(str(cache / dest.name))
            count = 0
            with subprocess.Popen(
                [
                    "ffmpeg",
                    "-v",
                    "error",
                    "-y",
                    "-f",
                    "rawvideo",
                    "-s",
                    "1024x576",
                    "-pix_fmt",
                    "bgr24",
                    "-r",
                    "20",
                    "-i",
                    "-",
                    "-an",
                    "-c:v",
                    "libx264",
                    "-pix_fmt",
                    "yuv420p",
                    "-crf",
                    "15",
                    "-movflags",
                    "+faststart",
                    str(temp),
                ],
                stdin=subprocess.PIPE,
            ) as encoder:
                while True:
                    ok, frame = video.read()
                    if not ok:
                        break
                    encoder.stdin.write(render(frame).tobytes())
                    count += 1
            video.release()
            if encoder.returncode or count != (144 if action == "idle" else 32):
                raise RuntimeError(f"Incomplete video: {dest.name}")
            temp.replace(dest)
            print(dest, flush=True)


if __name__ == "__main__":
    main()
