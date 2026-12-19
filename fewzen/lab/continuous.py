"""Render a whole exchange with a single neural portrait, including listening."""

import json
import subprocess
import time
from contextlib import closing
from pathlib import Path

import numpy as np
from accelerate import Detail, Pipeline, lab
from acting import dialogue, performance
from bust import Bust
from flashhead.stable import StableMouth
from oral import speech_cues
from performance import Director
from scipy.interpolate import PchipInterpolator


def load_track(path, timing=None):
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
            "f32le",
            "-",
        ]
    )
    audio = np.frombuffer(raw, "<f4")
    if not len(audio):
        raise ValueError("No audio in recording")
    if timing:
        return dialogue(audio, json.loads(Path(timing).read_text()))
    return audio, [(0, 0, len(audio) / 16000, 0)], speech_cues(path)


def resample(data, positions):
    """Interpolate controls in the motion model, never mix decoded images."""
    if len(data) < 2:
        return np.repeat(data, len(positions), axis=0)
    return PchipInterpolator(np.arange(len(data)), data, axis=0)(
        positions.clip(0, len(data) - 1)
    ).astype("f")


def plan(
    name, audio, spans, phones, fps, director, mouth, upper_body=False, *, track=None
):
    action = (
        track
        if track is not None
        else performance(audio, spans, upper_body=upper_body, reactions=upper_body)
    )
    _, volume, source, poses, eyes = director.direct(name, audio, track=action)
    poses, cues = mouth.motion(source, poses, audio, phones)
    n = max(1, round(len(audio) * fps / 16000))
    pos = np.arange(n) * (25 / fps)
    poses, eyes, cues, body = [
        resample(a, pos) for a in (poses, eyes, cues, action.body)
    ]
    eyes /= eyes.sum(axis=1, keepdims=True)
    return volume, source, poses, eyes, cues, body


def faces(pipe, mouth, controls):
    volume, source, poses, eyes, cues, _ = controls
    frames = pipe.frames(volume, source, poses, eyes)
    yield from mouth.frames(frames, None, None, cues=cues)


def write_video(target, path, renderer, frames, body, fps, *, finish=None, crf=14, encoder="software"):
    """Mux the original dialogue. Copy AAC without another lossy encode."""
    codec = subprocess.check_output(
        [
            "ffprobe",
            "-v",
            "error",
            "-select_streams",
            "a:0",
            "-show_entries",
            "stream=codec_name",
            "-of",
            "csv=p=0",
            str(path),
        ]
    ).strip()
    audio = ["-c:a", "copy"] if codec == b"aac" else ["-c:a", "aac", "-b:a", "160k"]
    temp = target.with_suffix(".part.mp4")
    command = [
        "ffmpeg",
        "-v",
        "error",
        "-y",
        "-f",
        "rawvideo",
        "-pix_fmt",
        "bgr24",
        "-s",
        f"{renderer.width}x{renderer.height}",
        "-r",
        str(fps),
        "-i",
        "-",
        "-i",
        str(path),
        "-map",
        "0:v",
        "-map",
        "1:a:0",
        *(
            ["-c:v", "h264_videotoolbox", "-allow_sw", "0", "-b:v", "12M"]
            if encoder == "hardware"
            else ["-c:v", "libx264", "-preset", "veryfast", "-crf", str(crf), "-threads", "5"]
        ),
        "-pix_fmt",
        "yuv420p",
        *audio,
        "-movflags",
        "+faststart",
        str(temp),
    ]
    start = time.perf_counter()
    try:
        with subprocess.Popen(command, stdin=subprocess.PIPE) as encoder:
            for i, (frame, pose) in enumerate(zip(frames, body, strict=True), 1):
                image = renderer.render(frame, pose)
                if finish is not None:
                    image = finish(image, i - 1)
                encoder.stdin.write(image.tobytes())
                if i % 150 == 0:
                    print(f"{i}/{len(body)} frames", flush=True)
        if encoder.returncode:
            raise RuntimeError("Could not encode performance")
        temp.replace(target)
    finally:
        temp.unlink(missing_ok=True)
    print(
        f"{target} · {len(body)} frames in {time.perf_counter() - start:.1f}s",
        flush=True,
    )


def render(name, path, timing=None, room=None, detail=False, upper_body=False):
    """Both decoders generate every pose on the same 30 Hz presentation clock."""
    kind = "detail" if detail else "live"
    framing = "body" if upper_body else "continuous"
    target = lab / f"{name}-{path.stem}-{framing}-{kind}.mp4"
    audio, spans, phones = load_track(path, timing)
    mouth = StableMouth(name)
    controls = plan(name, audio, spans, phones, 30, Director(), mouth, upper_body)
    renderer = Bust(name, room=room, upper_body=upper_body)
    with closing(Detail() if detail else Pipeline()) as pipe:
        write_video(
            target, path, renderer, faces(pipe, mouth, controls), controls[-1], 30
        )
