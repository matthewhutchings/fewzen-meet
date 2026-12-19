"""Continuous 25 Hz camera for private practice, sharing the export rig."""

from collections import deque
from concurrent.futures import ThreadPoolExecutor

import cv2
import numpy as np
from accelerate import BATCH
from acting import ease, performance
from bust import Bust
from flashhead.stable import StableMouth


def listen(action, phase, age, onset=0):
    """Use time in the current interaction, including when a render spans packets."""
    t = age + np.arange(len(action.pitch)) / 25

    def pulse(at, width):
        return np.exp(-0.5 * ((t - at) / width) ** 2)

    # Keep the direction consistent for all packets in one reaction.
    side = 1 if np.cos(onset * 0.74) >= 0 else -1
    if phase == "listen":
        action.body[:, 1] += 0.36 * pulse(0.86, 0.65)
        action.roll += side * 1.12 * pulse(1.05, 0.59)
        action.expression[:, 2, 1] -= 0.005 * pulse(0.41, 0.25)
    if phase in {"ack", "nod"}:
        at = 0.31 if phase == "ack" else 0.43
        amount = 2.58 + 0.54 * np.cos(onset) if phase == "ack" else 4.1
        action.pitch += 0.89 * pulse(at - 0.24, 0.13) - amount * pulse(at, 0.13)
        action.pitch += 0.73 * pulse(at + 0.21, 0.12)
        action.body[:, 1] += 0.56 * pulse(at, 0.66)
        action.body[:, 3] += 0.31 * pulse(at + 0.08, 0.25)
        action.expression[:, 2, 1] -= 0.009 * pulse(at - 0.47, 0.26)
        action.roll += side * 1.46 * pulse(at + 0.39, 0.61)
    if phase == "think":
        look = ease((t + 0.02) / 0.13) * ease((1.01 - t) / 0.16)
        action.expression[:, [11, 15], 0] -= side * 0.0065 * look[:, None]
        action.expression[:, [11, 15], 1] += 0.0026 * look[:, None]
        action.yaw -= side * 3.2 * pulse(0.69, 0.37)
        action.pitch -= 1.86 * pulse(0.62, 0.29)
        action.body[:, 2] += 0.76 * pulse(0.98, 0.4)


def join_motion(previous, poses, eyes, body, speaking):
    """Carry pose and velocity across requests, including cancelled streams."""
    if previous is None:
        return
    for i, (points, (anchor, velocity)) in enumerate(
        zip((poses, eyes, body), previous, strict=True)
    ):
        n = min(len(points), (9, 3, 13)[i])
        t = np.arange(n, dtype="f").reshape((-1,) + (1,) * anchor.ndim)
        difference = anchor - points[0]
        if speaking and i == 0:
            # Retain the opening consonant. Apply only the ongoing head
            # translation to the jaw and lips, excluding the old articulation.
            difference[[6, 12, 14, 17, 19, 20]] = np.median(difference, axis=0)
        points[:n] += ease(1 - t / (9, 3, 13)[i]) * (
            difference + velocity * (1 + t) * np.exp(-0.4 * t)
        )
    np.clip(eyes, 0, 1, out=eyes)
    eyes /= np.maximum(eyes.sum(axis=1, keepdims=True), 1e-5)


class Camera:
    """Cache geometry only. The decoder renders every frame from the same source."""

    def __init__(self, name, upper_body=False, room=None):
        # Leave performance cores for speech tracking and the two projectors.
        cv2.setNumThreads(2)
        self.name = name
        self.mouth = StableMouth(name)
        self.upper_body = upper_body
        self.renderer = Bust(name, 720, upper_body=upper_body, room=room)
        self.history = {}
        self.session = None
        self.lips = ThreadPoolExecutor(max_workers=1)
        self.pool = ThreadPoolExecutor(max_workers=2)

    def encode(self, frame, pose):
        full = self.renderer.render(frame.result(), pose)
        ok, jpg = cv2.imencode(".jpg", full, [cv2.IMWRITE_JPEG_QUALITY, 95])
        if not ok:
            raise RuntimeError("Could not encode camera frame")
        return jpg

    def frames(self, pipe, director, req, audio, cancelled):
        start = req["step"]
        if self.session != req["view"]:
            self.history.clear()
            self.session = req["view"]
        offset = (start % 15000) / 25
        speaking = req["phase"] == "speak"
        spans = (
            [(offset, offset, offset + len(audio) / 16000, offset)] if speaking else []
        )
        action = performance(
            audio,
            spans,
            offset=offset,
            upper_body=self.upper_body,
            reactions=self.upper_body,
        )
        if not speaking:
            listen(action, req["phase"], req["age"] / 25, (start - req["age"]) / 25)
        _, volume, src, poses, eyes = director.direct(self.name, audio, track=action)
        phones = req.get("phones", [])
        poses, cues = self.mouth.motion(src, poses, audio, phones)
        join_motion(self.history.get(start), poses, eyes, action.body, speaking)
        # Keep enough recent states for the browser to interrupt a queued
        # phrase at the exact frame on screen, not its final generated pose.
        self.history = {
            i: x for i, x in self.history.items() if start - 1700 < i < start
        }
        for k in range(len(poses)):
            self.history[start + k + 1] = [
                (p[k].copy(), p[k] - p[max(k - 1, 0)])
                for p in (poses, eyes, action.body)
            ]
        pending = deque()
        raw = pipe.frames(volume, src, poses, eyes, cancel=cancelled)
        # Serialise landmark tracking. Project and encode the previous
        # frames in parallel without a second queue of buffered images.
        self.mouth.reset_tracking()
        for i, frame in enumerate(raw):
            if not cancelled():
                face = self.lips.submit(self.mouth.apply, frame.copy(), cues[i])
                pending.append(self.pool.submit(self.encode, face, action.body[i]))
            # While Metal renders the next batch, the CPU can track lips and
            # project clothing on the previous one. Drain in whole batches so
            # the first frame of a new group never stalls its three neighbours.
            if len(pending) >= 2 * BATCH:
                for _ in range(BATCH):
                    yield pending.popleft().result()
        while pending:
            yield pending.popleft().result()
