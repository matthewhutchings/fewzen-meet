"""Composite a square neural performance over the original widescreen office."""

import argparse
import math
import json
import subprocess
from pathlib import Path

import cv2
import numpy as np
import onnxruntime as ort


def neutralize_cyan(frame):
    """Suppress cyan enamel in the registered Business crop, retaining luminance."""
    n = frame.shape[0]
    y0, y1 = round(n * 0.41), round(n * 0.69)
    x0, x1 = round(n * 0.29), round(n * 0.71)
    patch = frame[y0:y1, x0:x1].astype("f")
    b, g, r = cv2.split(patch)
    # A soft spatial window protects the jacket, eyes and office.
    v, u = np.ogrid[-1 : 1 : complex(0, len(b)), -1 : 1 : complex(0, b.shape[1])]
    weight = np.clip((1 - u**2 - v**2) * 2, 0, 1).astype("f")
    y = 0.114 * b + 0.587 * g + 0.299 * r
    strength = (
        weight
        * np.clip((np.minimum(b, g) - r) / 9, 0, 1)
        * np.clip((y - 44) / 42, 0, 1)
    )
    result = frame.copy()
    result[y0:y1, x0:x1] = np.clip(
        patch + (y[:, :, None] - patch) * strength[:, :, None], 0, 255
    ).astype("uint8")
    return result


def compose(
    source,
    output,
    model,
    room,
    zoom=1.12,
    fps=30,
    narration=None,
    camera="fixed",
    tracking=False,
    transparent=False,
    custom=False,
    timing=None,
    hold=0,
):
    cap = cv2.VideoCapture(str(source))
    side = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH))
    if (
        not side
        or side != cap.get(cv2.CAP_PROP_FRAME_HEIGHT)
        or cap.get(cv2.CAP_PROP_FPS) != 25
    ):
        raise ValueError("Expected a square 25 fps take")
    count = int(cap.get(cv2.CAP_PROP_FRAME_COUNT))
    cap.release()
    opts = ort.SessionOptions()
    opts.intra_op_num_threads = 4
    net = ort.InferenceSession(str(model), opts, providers=["CPUExecutionProvider"])
    img = cv2.imread(str(room))
    if img is None or (not custom and img.shape[0] != 1152):
        raise ValueError("Missing or invalid background")
    if custom:
        h, w = img.shape[:2]
        cw, ch = min(w, round(h * 16 / 9)), min(h, round(w * 9 / 16))
        img = img[
            (h - ch) // 2 : (h - ch) // 2 + ch, (w - cw) // 2 : (w - cw) // 2 + cw
        ]
    else:
        img = img[3:381]
    bg = cv2.resize(img, (1920, 1080), interpolation=cv2.INTER_CUBIC)
    bg = cv2.GaussianBlur(bg, (0, 0), 2 if custom else 7)
    duration = count / 25
    cuts = []
    if camera == "edited" and timing:
        rows = json.loads(timing.read_text())
        for prev, row in zip(rows, rows[1:]):
            t = (prev["end"] + row["reply"]) / 2
            if t - (cuts[-1] if cuts else 0) >= 4 and duration - t >= 2:
                cuts.append(t)
    dx = dy = 0
    last_gray = None
    # Motion interpolation happens before enlargement and compositing.
    decode = ["ffmpeg", "-v", "error", "-i", str(source)]
    if fps == 30:
        decode += [
            "-vf",
            f"tpad=start_mode=clone:start={hold}:stop_mode=clone:stop_duration=0.12,minterpolate=fps=30:mi_mode=mci:mc_mode=aobmc:me_mode=bidir:me=epzs:vsbmc=1",
        ]
    frames = round(count * fps / 25)
    decode += ["-frames:v", str(frames), "-f", "rawvideo", "-pix_fmt", "bgr24", "-"]
    encode = [
        "ffmpeg",
        "-v",
        "error",
        "-y",
        "-f",
        "rawvideo",
        "-s",
        "1920x1080",
        "-r",
        str(fps),
        "-pix_fmt",
        "bgra" if transparent else "bgr24",
        "-i",
        "-",
        "-i",
        str(narration or source),
        "-map",
        "0:v",
        "-map",
        "1:a:0",
    ]
    if transparent:
        encode += [
            "-c:v",
            "prores_ks",
            "-profile:v",
            "4",
            "-pix_fmt",
            "yuva444p10le",
            "-threads",
            "4",
            "-c:a",
            "pcm_s16le",
        ]
    else:
        encode += [
            "-c:v",
            "libx264",
            "-preset",
            "veryfast",
            "-crf",
            "15",
            "-pix_fmt",
            "yuv420p",
        ]
        encode += ["-c:a", "aac", "-b:a", "192k"] if narration else ["-c:a", "copy"]
        encode += ["-movflags", "+faststart"]
    encode.append(str(output))
    with (
        subprocess.Popen(decode, stdout=-1) as video,
        subprocess.Popen(encode, stdin=-1) as writer,
    ):
        for i in range(frames):
            raw = video.stdout.read(side * side * 3)
            if len(raw) != side * side * 3:
                raise RuntimeError("Truncated frame")
            im = np.frombuffer(raw, np.uint8).reshape(side, side, 3)
            rgb = (
                cv2.resize(im, (384, 384), interpolation=cv2.INTER_AREA)[
                    :, :, ::-1
                ].astype("f")
                / 127.5
                - 1
            )
            prob = net.run(None, {"input": rgb.transpose(2, 0, 1)[None]})[0][0, 0]
            t = i / fps
            push = 0
            if camera == "cinematic":
                push = 0.5 - 0.5 * math.cos(math.pi * t / max(1, min(16, duration)))
            elif camera == "edited":
                push = sum(t >= cut for cut in cuts) % 2
            width = round(540 * min(1.38, zoom + 0.08 * push)) * 2
            if tracking:
                gray = cv2.cvtColor(im, cv2.COLOR_BGR2GRAY)
                if last_gray is not None and points is not None:
                    new, ok, _ = cv2.calcOpticalFlowPyrLK(last_gray, gray, points, None)
                    if ok.sum() >= 5:
                        motion = np.median((new - points)[ok.ravel() == 1, 0], axis=0)
                        dx, dy = np.clip(
                            np.array([dx, dy]) * 0.98 + motion * width / side, -48, 48
                        )
                mask = np.zeros_like(gray)
                mask[side // 4 : side // 2, side // 3 : 2 * side // 3] = 255
                points = cv2.goodFeaturesToTrack(gray, 50, 0.02, 6, mask=mask)
                last_gray = gray
            x = round((1920 - width) / 2 - dx)
            y = int(np.clip(round((width - 1080) * 0.25 + dy), 0, width - 1080))
            alpha = cv2.resize(prob, (width, width), interpolation=cv2.INTER_LINEAR)[
                y : y + 1080
            ]
            a = np.clip((alpha - 0.075) / 0.85, 0, 1)[:, :, None]
            fg = cv2.resize(
                neutralize_cyan(im), (width, width), interpolation=cv2.INTER_LANCZOS4
            )[y : y + 1080]
            fg = cv2.addWeighted(fg, 1.22, cv2.GaussianBlur(fg, (0, 0), 1.35), -0.22, 0)
            if transparent:
                scene = np.zeros((1080, 1920, 4), dtype=np.uint8)
                scene[:, x : x + width, :3] = fg
                scene[:, x : x + width, 3] = (a[:, :, 0] * 255).astype("uint8")
            else:
                scene = bg.copy()
                scene[:, x : x + width] = (
                    fg * a + bg[:, x : x + width] * (1 - a)
                ).astype("uint8")
            writer.stdin.write(scene.tobytes())
            if (i + 1) % 8 == 0 or i + 1 == frames:
                print("wide", i + 1, frames, flush=True)
    if writer.returncode or video.returncode:
        raise RuntimeError("Export failed")


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("source", type=Path)
    p.add_argument("output", type=Path)
    p.add_argument("--model", default=".fewzen-avatar/models/modnet.onnx")
    p.add_argument("--room", default="fewzen/avatar/rooms.png")
    p.add_argument("--zoom", type=float, default=1.12)
    p.add_argument("--fps", type=int, choices=(25, 30), default=30)
    p.add_argument("--narration", type=Path)
    p.add_argument("--timing", type=Path)
    p.add_argument("--hold", type=int, choices=range(4), default=0)
    p.add_argument(
        "--camera", choices=("edited", "fixed", "cinematic"), default="fixed"
    )
    for flag in ("tracking", "custom", "transparent"):
        p.add_argument("--" + flag, action="store_true")
    args = p.parse_args()
    if not 1 <= args.zoom <= 1.35 or args.source.resolve() == args.output.resolve():
        p.error("Use zoom 1–1.35 and a separate destination")
    compose(**vars(args))
