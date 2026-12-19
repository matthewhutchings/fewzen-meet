"""Loopback lab worker. Audio in, streamed JPEG frames out. No recordings saved."""

import base64
import json
import signal
import sys
import traceback

import cv2
import numpy as np
from scipy.signal import resample_poly
from accelerate import Pipeline
from performance import Director, Portrait
from oral import Mouth
from flashhead.appearance import LearnedMouth
from flashhead.lips import RestoredMouth
from flashhead.stable import StableMouth

cancelled = False


def cancel(*_):
    global cancelled
    cancelled = True


def speak(req, pipe, director, mouth):
    name = req["name"]
    warm = req.get("warm", False)
    if warm:
        audio = np.zeros(8 * 640, dtype="f")
    else:
        samples = np.frombuffer(
            base64.b64decode(req["audio"], validate=True), dtype="<f4"
        )
        if not len(samples) or not np.isfinite(samples).all():
            raise ValueError("Invalid audio")
        audio = resample_poly(np.clip(samples, -1, 1), 2, 3)
    bg, vol, src, dest, lids = director.direct(name, audio, live=True)
    face = Portrait(bg)
    phones = req.get("phones", [])
    dest, cues = mouth.motion(src, dest, audio, phones)
    frames = pipe.frames(vol, src, dest, lids, cancel=lambda: cancelled)
    encoding = [cv2.IMWRITE_JPEG_QUALITY, 94]
    if isinstance(mouth, RestoredMouth):
        # Preserve full chroma at the moving lip edge.
        encoding = [
            cv2.IMWRITE_JPEG_QUALITY,
            97,
            cv2.IMWRITE_JPEG_SAMPLING_FACTOR,
            cv2.IMWRITE_JPEG_SAMPLING_FACTOR_444,
        ]
    for frame in mouth.frames(frames, audio, phones, cues=cues):
        if cancelled or warm:
            continue
        ok, data = cv2.imencode(".jpg", face.patch(frame), encoding)
        if not ok:
            raise RuntimeError("JPEG encoding failed")
        print(json.dumps(dict(frame=base64.b64encode(data).decode())), flush=True)


def main():
    global cancelled
    signal.signal(signal.SIGUSR1, cancel)
    pipe = None
    director = Director()
    mouth = Mouth()
    learned = {}
    try:
        for line in sys.stdin:
            cancelled = False
            try:
                if pipe is None:
                    pipe = Pipeline()
                request = json.loads(line)
                mode = request.get("mouth")
                if mode == "continuous":
                    # Allow a new utterance to preempt a listening request
                    # before its first full image reaches the browser.
                    print('{"cancellable":true}', flush=True)
                    from live_scene import Camera

                    shot = request.get("framing", "close")
                    key = (mode, request["name"], shot)
                    if key not in learned:
                        learned[key] = Camera(
                            request["name"],
                            upper_body=shot in ("body", "warm"),
                            room="original" if shot == "warm" else None,
                        )
                    audio = np.zeros(640 * request.get("count", 8), dtype="f")
                    if request["phase"] == "speak":
                        samples = np.frombuffer(
                            base64.b64decode(request["audio"], validate=True),
                            dtype="<f4",
                        )
                        if not len(samples) or not np.isfinite(samples).all():
                            raise ValueError("Invalid audio")
                        audio = resample_poly(np.clip(samples, -1, 1), 2, 3)
                    for frame in learned[key].frames(
                        pipe, director, request, audio, lambda: cancelled
                    ):
                        if not cancelled and not request.get("warm"):
                            print(
                                json.dumps(
                                    dict(frame=base64.b64encode(frame).decode())
                                ),
                                flush=True,
                            )
                    print('{"end":true}', flush=True)
                    continue
                if mode is None:  # Also support a lab launched before this update.
                    mode = (
                        "adaptive"
                        if request.get("adaptive")
                        else "trained"
                        if request.get("trained")
                        else "performance"
                    )
                key = (mode, request["name"]) if mode in {"restore", "stable"} else mode
                if key not in learned:
                    if mode == "stable":
                        learned[key] = StableMouth(request["name"])
                    elif mode == "restore":
                        learned[key] = RestoredMouth(request["name"])
                    elif mode in {"adaptive", "trained"}:
                        learned[key] = LearnedMouth(adaptive=mode == "adaptive")
                speak(request, pipe, director, learned.get(key, mouth))
                print('{"end":true}', flush=True)
            except BrokenPipeError:
                break
            except Exception:
                traceback.print_exc(file=sys.stderr)
                if pipe is not None:
                    pipe.close()
                    pipe = None
                print('{"error":"portrait"}', flush=True)
    finally:
        if pipe is not None:
            pipe.close()


if __name__ == "__main__":
    main()
