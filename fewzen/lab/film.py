"""Offline presenter. Render the face once and re-use that take for alternative edits."""

from contextlib import closing
from pathlib import Path
import json
import time
import numpy as np
from acting import ease, performance
from oral import CONTACT_LEAD, FPS as DRIVER_FPS
from continuous import (
    Director,
    StableMouth,
    Detail,
    Pipeline,
    load_track,
    plan,
    faces,
    Bust,
    write_video,
)

FPS = 30
SIZE = 512 * 512 * 3


def contact_pass(source, poses, phones):
    """Retain brief bilabial stops when sampling the 25 Hz driver at 30 Hz."""
    opening = poses[:, 19, 1] - poses[:, 20, 1] - (source[0, 19, 1] - source[0, 20, 1])
    adjustment = np.zeros_like(opening)
    previous = 0
    for phoneme, end in phones:
        at = ((previous + end) * 0.5 - CONTACT_LEAD / DRIVER_FPS) * FPS
        previous = end
        if phoneme not in ("p", "b", "m"):
            continue
        i = round(at)
        nearby = np.arange(max(0, i - 2), min(i + 3, len(poses)))
        candidates = nearby[np.abs(nearby - at) <= 1.25]
        if not candidates.size or opening[candidates].min() <= 0.005:
            continue
        # Approximate a soft contact with a short lead and release. Adjust
        # only the vertical controls of the jaw and upper lip before decoding.
        weight = np.exp(-0.5 * ((nearby - at) / 0.88) ** 2)
        close = np.clip(opening[nearby] + 0.003, 0, 0.015) * weight
        adjustment[nearby] = np.maximum(adjustment[nearby], close)
    result = poses.copy()
    result[:, 19, 1] -= 0.59 * adjustment
    result[:, 20, 1] += 0.41 * adjustment
    return result


def emotion_weights(t, spans, beats):
    """Blend on changes only, carrying the current tone through silence."""
    weights = {
        key: np.zeros_like(t, dtype=float)
        for key in ("curiosity", "concern", "confidence", "amusement")
    }
    current = "neutral"
    for beat, (_, start, _, _) in zip(beats, spans, strict=True):
        target = beat.get("emotion", current)
        if target == current:
            continue
        blend = ease((t - start + 0.30) / 0.74)
        for key, curve in weights.items():
            curve += (float(key == target) - curve) * blend
        current = target
    for curve in weights.values():
        curve *= ease((t[-1] - t) / 0.48)
    return weights


def sustain(take, t, spans, beats):
    curves = emotion_weights(t, spans, beats)
    curious, concerned, confident, amused = (
        curves[key] for key in ("curiosity", "concern", "confidence", "amusement")
    )
    # Let attention develop across the phrase. Keep the jaw audio-driven.
    take.expression[:, 2, 1] -= 0.005 * curious + 0.002 * concerned
    take.expression[:, 1, 1] += 0.001 * curious + 0.005 * concerned
    take.expression[:, [11, 15], 1] += 0.0018 * concerned[:, None]
    take.roll += -1.7 * curious + 1.3 * concerned + 0.9 * amused
    take.pitch += 0.8 * curious - 1.8 * concerned + 1.25 * confident
    take.body[:, 1] += 0.36 * curious + 0.40 * concerned - 0.24 * confident
    take.body[:, 2] += 0.34 * confident
    take.smile = 0.72 * amused


def direction(audio, spans, beats):
    # All beats belong to one speaker. Do not trigger the interview listener
    # between sentences. Keep the audio model in charge of the lower face.
    take = performance(audio, spans, upper_body=True, reactions=True)
    t = np.arange(len(take.pitch)) / 25

    def pulse(at, sigma):
        return np.exp(-0.5 * ((t - at) / sigma) ** 2)

    sustain(take, t, spans, beats)
    for i, (beat, (_, a, b, _)) in enumerate(zip(beats, spans, strict=True)):
        # Gestures lead into the pause and release before the next line.
        stop = spans[i + 1][1] if i + 1 < len(spans) else len(t) / 25
        expression = beat.get("expression", "neutral")
        weight = ease((t - b + 0.32) / 0.45) * ease((stop - t) / 0.36)
        if expression == "smile":
            take.smile = np.maximum(take.smile, weight)
        elif expression == "thinking":
            take.expression[:, [11, 15], 1] += 0.004 * weight[:, None]
            take.expression[:, 2, 1] += 0.003 * weight
            take.pitch -= 1.8 * weight
            take.roll += 1.25 * weight
        elif expression == "looking":
            glance = ease((t - b + 0.39) / 0.21) * ease((stop - t - 0.13) / 0.21)
            take.expression[:, [11, 15], 0] += 0.006 * glance[:, None]
            take.yaw += 3.2 * weight
        cue = beat["cue"]
        finish = b - 0.22
        turn = pulse((a + b) * 0.5, 0.3 * (b - a))
        take.body[:, 2] += 0.46 * pulse(a - 0.14, 0.25)
        take.body[:, 1] += 0.12 * pulse(a + 0.3, 0.55)
        if cue == "promise":
            take.roll += 0.8 * turn
            take.body[:, 4] -= 0.32 * turn
            take.pitch -= 1.24 * pulse(finish, 0.18)
        elif cue == "question":
            take.body[:, 1] += 0.46 * turn
            take.roll -= 1.55 * pulse(finish - 0.35, 0.63)
            take.expression[:, 2, 1] -= 0.008 * pulse(finish - 0.3, 0.42)
            take.expression[:, 1, 1] += 0.003 * pulse(finish - 0.3, 0.42)
            take.pitch += 1.35 * pulse(finish, 0.41)
        elif cue == "example":
            # A quick glance just before the illustrative sentence, then
            # look back to the lens before the shoulders finish turning.
            take.expression[:, [11, 15], 0] += 0.0048 * pulse(a + 0.43, 0.14)[:, None]
            take.yaw += 1.65 * pulse(a + 0.57, 0.36)
            take.body[:, 4] += 0.33 * pulse(a + 0.73, 0.66)
            take.body[:, 6] += 0.42 * pulse(a + 0.88, 0.49)
        elif cue == "assure":
            take.pitch += 0.75 * pulse(a + 0.14, 0.15) - 1.93 * pulse(a + 0.43, 0.18)
            take.body[:, 1] += 0.39 * pulse(a + 0.46, 0.58)
            take.body[:, 3] += 0.17 * pulse(a + 0.51, 0.34)
        elif cue == "invite":
            take.body[:, 1] += 0.42 * turn
            take.roll += 1.22 * turn
            take.pitch -= 1.47 * pulse(finish + 0.05, 0.21)
            take.blink *= 1 - 0.94 * pulse(b, 0.54)
    take.expression[:, [3, 7], 1] -= 0.0045 * take.smile[:, None]
    return take


def prepare(folder, name, engine, treatment="restrained"):
    wav = folder / "voice.wav"
    timing = folder / "timing.json"
    beats = json.loads(timing.read_text())
    audio, spans, phones = load_track(wav, timing)
    track = direction(audio, spans, beats)
    from flashhead.film_mouth import FilmMouth

    restrained = treatment == "restrained"
    mouth = FilmMouth(name) if restrained else StableMouth(name)
    controls = plan(
        name,
        audio,
        spans,
        phones,
        FPS,
        Director(film_mouth=restrained),
        mouth,
        True,
        track=track,
    )
    vol, src, poses, eyes, cues, body = controls
    controls = vol, src, contact_pass(src, poses, phones), eyes, cues, body
    start = time.monotonic()
    prefix = folder / ("." + name + "-" + engine)
    data = Path(str(prefix) + ".bgr")
    temp = data.with_suffix(".part")
    try:
        with (
            closing(Detail() if engine == "detail" else Pipeline()) as pipe,
            temp.open("wb") as out,
        ):
            for i, frame in enumerate(faces(pipe, mouth, controls), 1):
                out.write(frame.tobytes())
                if i % 60 == 0:
                    print(
                        f"Face {i}/{len(body)} · {time.monotonic() - start:.1f}s",
                        flush=True,
                    )
        if temp.stat().st_size != len(body) * SIZE:
            raise RuntimeError("Incomplete take")
        np.save(str(prefix) + ".npy", body)
        temp.replace(data)
    finally:
        temp.unlink(missing_ok=True)
    print(f"Rendered {len(body)} poses in {time.monotonic() - start:.1f}s", flush=True)
    return data, body


def shot_changes(beats):
    """Place camera cuts in breaths. Keep short pieces on a single lens."""
    close = beats[0]["cue"] in ("promise", "question")
    changes = [(0, close)]
    for last, new in zip(beats, beats[1:]):
        cue = new["cue"]
        at = round((last["end"] + new["reply"]) * 0.5 * FPS)
        if cue not in ("example", "explain", "assure", "invite"):
            continue
        tight = cue in ("assure", "invite")
        if (
            tight != changes[-1][1]
            and at - changes[-1][0] >= 4 * FPS
            and beats[-1]["end"] * FPS - at >= 3 * FPS
        ):
            changes.append((at, tight))
    return changes


class Edit:
    """Reproject the same face and fabric in two camera framings."""

    width, height = 1920, 1080

    def __init__(self, name, beats, room=None):
        import cv2
        from accelerate import root

        self.frame = 0
        self.changes = shot_changes(beats)
        self.views = {}
        for tight in set(t for _, t in self.changes):
            height = 1296 if tight else self.height
            lens = Bust(
                name,
                height,
                room=room or root / "fewzen/avatar/study.png",
                upper_body=True,
            )
            lens.room = cv2.GaussianBlur(
                lens.room, (0, 0), height / (230 if tight else 300)
            )
            self.views[tight] = lens

    def render(self, frame, pose):
        tight = next(v for i, v in reversed(self.changes) if i <= self.frame)
        self.frame += 1
        scene = self.views[tight].render(frame, pose)
        if tight:
            x = (scene.shape[1] - self.width) // 2
            return scene[28 : 28 + self.height, x : x + self.width]
        return scene


def read_frames(data, count):
    with data.open("rb") as f:
        for _ in range(count):
            pixels = f.read(SIZE)
            if len(pixels) != SIZE:
                raise ValueError("Truncated face take")
            yield np.frombuffer(pixels, "u1").reshape(512, 512, 3)


def export(folder, name, data, body, room=None, *, defined=False, camera="both", encoder="software"):
    import cv2

    cv2.setNumThreads(2)
    beats = json.loads((folder / "timing.json").read_text())
    from flashhead.definition import Definition

    definition = Definition(name) if defined else None
    views = []
    if camera in ("both", "fixed"):
        views.append(("presenter", Bust(name, upper_body=True)))
    if camera in ("both", "edited"):
        views.append(("film", Edit(name, beats, room)))
    for file, view in views:

        def finish(image, index):
            tight = file == "film" and next(
                v for i, v in reversed(view.changes) if i <= index
            )
            return definition.apply(image, tight)

        write_video(
            folder / (file + ".mp4"),
            folder / "narration.m4a",
            view,
            read_frames(data, len(body)),
            body,
            FPS,
            finish=finish if defined else None,
            crf=11 if defined else 14,
            encoder=encoder,
        )


def render(folder, name, engine, room, treatment="restrained", camera="both", encoder="software"):
    data, body = prepare(folder, name, engine, treatment)
    try:
        export(folder, name, data, body, room, defined=treatment == "restrained", camera=camera, encoder=encoder)
    finally:
        data.unlink(missing_ok=True)
        data.with_suffix(".npy").unlink(missing_ok=True)


if __name__ == "__main__":
    import argparse

    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("folder", type=Path)
    parser.add_argument(
        "--portrait", choices=("business", "studio", "relaxed"), default="business"
    )
    parser.add_argument("--engine", choices=("detail", "live"), default="detail")
    parser.add_argument("--camera", choices=("both", "fixed", "edited"), default="both")
    parser.add_argument("--encoder", choices=("hardware", "software"), default="software")
    parser.add_argument("--room", type=Path)
    parser.add_argument("--mouth", choices=("stable", "restrained"))
    args = parser.parse_args()
    saved = (
        json.loads((args.folder / "script.json").read_text())
        if (args.folder / "script.json").exists()
        else {}
    )
    treatment = args.mouth or saved.get("mouth", "restrained")
    if treatment not in ("stable", "restrained"):
        parser.error("Unknown mouth setting")
    render(args.folder, args.portrait, args.engine, args.room, treatment, args.camera, args.encoder)
