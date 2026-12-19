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


def matte(net, photo):
    rgb = (
        cv2.resize(photo, (384, 384), interpolation=cv2.INTER_AREA)[:, :, ::-1].astype(
            "f"
        )
        / 127.5
        - 1
    )
    return net.run(None, {"input": rgb.transpose(2, 0, 1)[None]})[0][0, 0]


class Scene:
    """Keep the original set, desk and props outside the moving head and shoulders."""

    def __init__(self, file, crop, start, net):
        self.bg = cv2.imread(file)
        if self.bg is None or self.bg.shape[:2] != (941, 1672):
            raise ValueError("Missing or invalid scene master")
        x, y, n = crop
        self.region = np.s_[y : y + n, x : x + n]
        self.size = n
        self.anchor = (x + n / 2, y + n * 0.13)
        v, u = np.ogrid[0 : 1 : complex(n), 0 : 1 : complex(n)]
        # Keep the hair opaque up to the top of the image. Use a longer
        # feather down the shirt so the hands and lower torso stay still.
        edge = np.minimum(np.minimum(u, 1 - u) / 0.18, (1 - v) / 0.26)
        if y:
            edge = np.minimum(edge, v / 0.055)
        # Preserve the original room outside a soft motion allowance around
        # the presenter. A single matte per cut avoids flickering edges.
        mask = matte(net, self.bg[self.region])
        if np.mean(mask > 0.5) > 0.06:
            mask = cv2.dilate(
                (mask > 0.12).astype("f"),
                cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (59, 59)),
            )
            mask = cv2.GaussianBlur(mask, (0, 0), 5)
            edge = np.minimum(edge, cv2.resize(mask, (n, n)))
        a = np.clip(edge, 0, 1).astype("f")
        self.alpha = cv2.merge([a * a * (3 - 2 * a)] * 3)
        self.base = self.bg[self.region].astype("f") * (1 - self.alpha)

    def frame(self, im, zoom):
        fg = cv2.resize(im, (self.size, self.size), interpolation=cv2.INTER_CUBIC)
        fg = cv2.addWeighted(fg, 1.22, cv2.GaussianBlur(fg, (0, 0), 1.3), -0.22, 0)
        self.bg[self.region] = fg * self.alpha + self.base
        h, w = self.bg.shape[:2]
        x, y = self.anchor
        transform = np.float32(
            [
                [zoom * 1920 / w, 0, (1 - zoom) * x * 1920 / w],
                [0, zoom * 1080 / h, (1 - zoom) * y * 1080 / h],
            ]
        )
        return cv2.warpAffine(
            self.bg,
            transform,
            (1920, 1080),
            flags=cv2.INTER_CUBIC,
            borderMode=cv2.BORDER_REPLICATE,
        )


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
    sequence=None,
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
    if sequence:
        plan = json.loads(sequence.read_text())
        index = -1
        multi = len({r["file"] for r in plan}) > 1
    else:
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
    if sequence and multi and fps == 30:
        # Avoid interpolating a hybrid face across hard cuts.
        decode[-1] = decode[-1].split(",minterpolate")[0] + ",fps=30"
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
            t = i / fps
            push = 0
            if camera == "cinematic":
                push = 0.5 - 0.5 * math.cos(math.pi * t / max(1, min(16, duration)))
            elif camera == "edited":
                push = sum(t >= cut for cut in cuts) % 2
            if sequence:
                clock = max(0, math.floor((i + 0.5) * 25 / fps) - hold)
                if index + 1 < len(plan) and clock >= plan[index + 1]["start"]:
                    index += 1
                    row = plan[index]
                    shot = Scene(row["file"], row["crop"], row["start"], net)
                if multi and camera == "edited":
                    push = 0
                scene = shot.frame(im, zoom + 0.055 * push)
                writer.stdin.write(scene.tobytes())
                continue
            prob = matte(net, im)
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
    p.add_argument("--sequence", type=Path)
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
