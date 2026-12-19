"""Build an offline four-way comparison with a single narration clock."""

import sys
import subprocess
import json
from pathlib import Path
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "lab"))
import sync_check

folder = Path(sys.argv[1]).resolve()
# Square widths chosen to show similar face sizes while leaving head motion intact.
variants = [
    ("3D", folder.parent / "performance-v2/after.mp4", 1080, 0, 654, 223),
    ("Detail", folder / "detail.mp4", 800, 70, 400, 192),
    ("FlashHead Pro", folder / "diffusion.mp4", 340, 4, 210, 72),
    ("Hybrid", folder / "hybrid.mp4", 800, 70, 400, 192),
]


def decode(path, *args):
    return subprocess.check_output(
        ["ffmpeg", "-v", "error", "-i", str(path), *args, "-"]
    )


net = sync_check.model()
inputs = []
filters = []
results = {}
audio = np.frombuffer(
    decode(folder / "narration.wav", "-ar", "16000", "-ac", "1", "-f", "s16le"), "<i2"
)
for i, (name, path, w, y, box, top) in enumerate(variants):
    stream = json.loads(
        subprocess.check_output(
            [
                "ffprobe",
                "-v",
                "error",
                "-select_streams",
                "v:0",
                "-show_streams",
                "-of",
                "json",
                str(path),
            ]
        )
    )["streams"][0]
    if abs(float(stream["duration"]) - len(audio) / 16000) > 0.05:
        raise ValueError(f"Duration mismatch for {path}")
    frames = np.frombuffer(
        decode(
            path,
            "-an",
            "-vf",
            f"fps=25,crop={box}:{box}:(iw-ow)/2:{top},scale=224:224",
            "-pix_fmt",
            "bgr24",
            "-f",
            "rawvideo",
        ),
        np.uint8,
    ).reshape(-1, 224, 224, 3)
    v, a = sync_check.encode(net, frames, audio)
    results[name] = dict(
        width=stream["width"],
        height=stream["height"],
        fps=stream["avg_frame_rate"],
        sync=sync_check.measure(v, a),
        control_ms=sync_check.measure(v.roll(5, 0), a)["lip_delay_ms"],
    )
    print(name, results[name], flush=True)
    inputs.extend(["-i", str(path)])
    filters.append(
        f"[{i}:v]crop={w}:{w}:(iw-ow)/2:{y},scale=540:540,setsar=1,fps=30[v{i}]"
    )
filters.append(
    "[v0][v1][v2][v3]xstack=inputs=4:layout=0_0|540_0|0_540|540_540:shortest=1[grid]"
)
subprocess.run(
    [
        "ffmpeg",
        "-y",
        "-v",
        "error",
        *inputs,
        "-i",
        str(folder / "narration.wav"),
        "-filter_complex",
        ";".join(filters),
        "-map",
        "[grid]",
        "-map",
        "4:a",
        "-c:v",
        "libx264",
        "-crf",
        "16",
        "-preset",
        "veryfast",
        "-pix_fmt",
        "yuv420p",
        "-c:a",
        "aac",
        "-b:a",
        "160k",
        "-movflags",
        "+faststart",
        str(folder / "comparison.mp4"),
    ],
    check=True,
)
(folder / "metrics.json").write_text(json.dumps(results, indent=2))
(folder / "review.html").write_bytes(Path(__file__).with_name("review.html").read_bytes())
