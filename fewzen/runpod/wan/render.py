"""Run a directed take inside a dedicated pod using the local ComfyUI server."""

import argparse
import json
import math
import subprocess
import time
import urllib.error
import urllib.request
from pathlib import Path

from graph import graph


def request(path, data=None):
    req = urllib.request.Request(
        "http://127.0.0.1:8188/" + path,
        data=json.dumps(data).encode() if data else None,
        headers={"Content-Type": "application/json"},
    )
    try:
        with urllib.request.urlopen(req, timeout=90) as response:
            return json.load(response)
    except urllib.error.HTTPError as e:
        raise RuntimeError(e.read(1500).decode(errors="replace")) from e


def check_take(path):
    """A successful GPU job can still encode black frames after a numerical error."""
    frames = subprocess.check_output(
        [
            "ffmpeg",
            "-nostdin",
            "-v",
            "error",
            "-xerror",
            "-i",
            str(path),
            "-map",
            "0:v:0",
            "-vf",
            "scale=32:18:flags=area,format=gray",
            "-f",
            "rawvideo",
            "-",
        ]
    )
    size = 32 * 18
    if not frames or len(frames) % size:
        raise RuntimeError("Wan produced no complete video frames")
    for offset in range(0, len(frames), size):
        if max(frames[offset : offset + size]) <= 1:
            raise RuntimeError(f"Wan produced a black frame at index {offset // size}")


def render(recipe, destination):
    nodes = graph(**recipe)
    target = destination / (recipe["name"] + ".mp4")
    if target.exists():
        raise FileExistsError(target)
    voice = Path("input") / (recipe["audio"] + ".wav")
    if (
        not voice.is_file()
        or not (Path("input") / (recipe["image"] + ".jpg")).is_file()
    ):
        raise FileNotFoundError("Stage the JPEG and WAV in the ComfyUI input directory")
    duration = float(
        subprocess.check_output(
            [
                "ffprobe",
                "-v",
                "error",
                "-show_entries",
                "format=duration",
                "-of",
                "csv=p=0",
                str(voice),
            ]
        )
    )
    available = ((recipe["length"] + 3) * len(recipe["prompts"]) - 3) / 16
    if not 0 < duration <= available + 0.00001:
        raise ValueError(
            "Increase the block length or provide another direction to cover all speech"
        )
    destination.mkdir(parents=True, exist_ok=True)
    result = request("prompt", {"prompt": nodes})
    job = result["prompt_id"]
    print(job, flush=True)
    deadline = time.monotonic() + 3000
    while time.monotonic() < deadline:
        row = request("history/" + job).get(job)
        if row:
            if row["status"]["status_str"] != "success":
                raise RuntimeError(str(row["status"])[:1500])
            break
        time.sleep(3)
    else:
        raise TimeoutError("Check the local ComfyUI queue before retrying")
    save = next(
        key for key, value in nodes.items() if value["class_type"] == "SaveImage"
    )
    files = row["outputs"][save]["images"]
    if len(files) < math.ceil(duration * 16):
        raise RuntimeError("Model did not finish the utterance")
    tmp = target.with_suffix(".partial.mp4")
    with subprocess.Popen(
        [
            "ffmpeg",
            "-v",
            "error",
            "-y",
            "-f",
            "image2pipe",
            "-framerate",
            "16",
            "-i",
            "-",
            "-i",
            str(voice),
            "-map",
            "0:v",
            "-map",
            "1:a",
            "-t",
            str(duration),
            "-c:v",
            "libx264",
            "-pix_fmt",
            "yuv420p",
            "-crf",
            "13",
            "-preset",
            "fast",
            "-c:a",
            "aac",
            "-b:a",
            "160k",
            "-movflags",
            "+faststart",
            str(tmp),
        ],
        stdin=subprocess.PIPE,
    ) as proc:
        for frame in files[: math.ceil(duration * 16)]:
            path = Path("output") / frame["subfolder"] / frame["filename"]
            proc.stdin.write(path.read_bytes())
    if proc.returncode:
        raise RuntimeError("Encoding failed")
    try:
        check_take(tmp)
        tmp.replace(target)
    finally:
        tmp.unlink(missing_ok=True)
    print("DONE", target, flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("recipe", type=Path)
    parser.add_argument("--out", type=Path, default=Path("output"))
    args = parser.parse_args()
    render(json.loads(args.recipe.read_text()), args.out)
