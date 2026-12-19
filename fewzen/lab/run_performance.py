"""Render a timing test at 25fps with the original audio."""

from pathlib import Path
import subprocess, time, argparse
import numpy as np
from accelerate import Pipeline, Detail, lab
from performance import Director, Portrait, prepare_portraits
from oral import Mouth, speech_cues
from flashhead.appearance import MATERIALS, LearnedMouth
from flashhead.lips import RestoredMouth
from flashhead.stable import StableMouth
from flashhead.restoration import WEIGHTS


def render(pipe, director, name, path, mode=None):
    previous = mode == "original"
    t = time.perf_counter()
    raw = subprocess.check_output(
        [
            "ffmpeg",
            "-v",
            "error",
            "-i",
            str(path),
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
    bg, f, s, d, eyes = director.direct(name, audio, previous=previous)
    face = Portrait(bg)
    print(
        f"{len(d)} frames, audio and motion in {time.perf_counter() - t:.2f}s",
        flush=True,
    )
    kind = "detail" if isinstance(pipe, Detail) else "performance"
    if mode and not previous:
        kind += "-" + mode
    target = lab / f"{name}-{path.stem}-{'original' if previous else kind}.mp4"
    tmp = target.with_suffix(".part.mp4")
    with subprocess.Popen(
        [
            "ffmpeg",
            "-loglevel",
            "error",
            "-y",
            "-f",
            "rawvideo",
            "-pix_fmt",
            "bgr24",
            "-s",
            "1024x576",
            "-r",
            "25",
            "-i",
            "-",
            "-i",
            str(path),
            "-map",
            "0:v",
            "-map",
            "1:a",
            "-c:v",
            "libx264",
            "-threads",
            "4",
            "-preset",
            "veryfast",
            "-crf",
            "14",
            "-pix_fmt",
            "yuv420p",
            "-c:a",
            "aac",
            "-movflags",
            "+faststart",
            str(tmp),
        ],
        stdin=subprocess.PIPE,
    ) as p:
        times = []
        if previous or mode == "driver":
            frames = pipe.frames(f, s, d, eyes)
        else:
            if mode in {"stable", "laugh"}:
                mouth = StableMouth(name)
            elif mode == "restore":
                mouth = RestoredMouth(name)
            elif mode in {"trained", "adaptive"}:
                mouth = LearnedMouth(adaptive=mode == "adaptive")
            else:
                mouth = Mouth()
            phones = [] if mode == "laugh" else speech_cues(path)
            d, cues = mouth.motion(s, d, audio, phones)
            frames = mouth.frames(pipe.frames(f, s, d, eyes), audio, phones, cues=cues)
        for frame in frames:
            p.stdin.write(face.wide(frame).tobytes())
            times.append(time.perf_counter() - t)
    if p.returncode:
        raise RuntimeError("ffmpeg failed")
    tmp.replace(target)
    total = time.perf_counter() - t
    rate = (len(d) - 1) / max(times[-1] - times[0], 1e-6)
    lead = max(stamp - i / 25 for i, stamp in enumerate(times))
    print(
        f"{target} · {total:.2f}s total · {rate:.1f} fps after first frame · {lead:.2f}s minimum playback buffer",
        flush=True,
    )


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "name", choices=["business", "studio", "relaxed"], default="business", nargs="?"
    )
    parser.add_argument("audio", type=Path, nargs="*")
    parser.add_argument("--engine", choices=["live", "detail"], default="live")
    mouth_settings = parser.add_mutually_exclusive_group()
    mouth_settings.add_argument(
        "--body",
        action="store_const",
        dest="mode",
        const="body",
        help="Render the wider continuous camera with chest and upper arms",
    )
    mouth_settings.add_argument(
        "--continuous",
        action="store_const",
        dest="mode",
        const="continuous",
        help="Render a 1080p conversation with one continuous face and upper body",
    )
    parser.add_argument(
        "--turns", type=Path, help="JSON reply windows for a mixed conversation"
    )
    parser.add_argument(
        "--room", type=Path, help="Optional local room background photograph"
    )
    mouth_settings.add_argument(
        "--trained", action="store_const", dest="mode", const="trained"
    )
    mouth_settings.add_argument(
        "--adaptive", action="store_const", dest="mode", const="adaptive"
    )
    mouth_settings.add_argument(
        "--restore", action="store_const", dest="mode", const="restore"
    )
    mouth_settings.add_argument(
        "--stable", action="store_const", dest="mode", const="stable"
    )
    mouth_settings.add_argument(
        "--laugh",
        action="store_const",
        dest="mode",
        const="laugh",
        help="Use the Stable mouth and a dedicated expression for one isolated chuckle",
    )
    mouth_settings.add_argument(
        "--driver-only",
        action="store_const",
        dest="mode",
        const="driver",
        help="Export the current neural motion without mouth processing",
    )
    mouth_settings.add_argument(
        "--previous-mouth",
        action="store_const",
        dest="mode",
        const="original",
        help="Render the earlier animation for comparison",
    )
    parser.add_argument(
        "--expressive",
        action="store_true",
        help="Retained for compatibility. Both modes include expression.",
    )
    args = parser.parse_args()
    upper_body = args.mode == "body"
    if upper_body:
        args.mode = "continuous"
    if (
        args.mode in {"trained", "adaptive", "restore", "stable", "laugh", "continuous"}
        and not MATERIALS.exists()
    ):
        parser.error("Run ./Fewzen.command --train-mouth first")
    if (
        args.mode in {"restore", "stable", "laugh", "continuous"}
        and not WEIGHTS.exists()
    ):
        parser.error("Run ./Fewzen.command --train-restoration first")
    if (args.turns or args.room) and args.mode != "continuous":
        parser.error("--turns and --room require --continuous or --body")
    if args.turns and len(args.audio) != 1:
        parser.error("Supply one recording for the reply windows")
    if not args.audio:
        if args.mode == "laugh":
            sample = lab / "samples/chuckle.wav"
            if not sample.exists():
                parser.error(
                    "Supply a short WAV before --laugh or run bash fewzen/lab/chuckle.sh"
                )
            args.audio = [sample]
        else:
            args.audio = [lab / "samples/fable-0.wav"]
    if not (lab / f"{args.name}-source.png").exists():
        prepare_portraits()
    if args.mode == "continuous":
        from continuous import render as render_scene

        for file in args.audio:
            render_scene(
                args.name,
                file,
                args.turns,
                args.room,
                args.engine == "detail",
                upper_body,
            )
        raise SystemExit
    ps = Detail() if args.engine == "detail" else Pipeline()
    try:
        if args.mode == "laugh":
            from laughter import LaughDirector

            director = LaughDirector()
        else:
            director = Director()
        for file in args.audio:
            render(ps, director, args.name, file, args.mode)
    finally:
        ps.close()
