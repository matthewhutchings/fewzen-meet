"""Per-pod FIFO. Only one owner of the voice model and render stage at a time."""

import asyncio
import base64
import hmac
import json
import os
import re
import shutil
import signal
import sys
import time
import uuid
import wave
from pathlib import Path

import httpx
import numpy as np
from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import FileResponse


def split(text):
    for line in re.split(r"(?<=[.!?])\s+|\n+", text.strip()):
        while len(line) > 180:
            cut = line.rfind(" ", 0, 181)
            if cut <= 0:
                raise HTTPException(422, "Please shorten long words or URLs")
            yield line[:cut]
            line = line[cut:].lstrip()
        if line.strip():
            yield line.strip()


def phrases(lines):
    # Short isolated greetings often change speaker or stop halfway through a name.
    pending = ""
    for line in lines:
        if pending and (
            len(pending) + 1 + len(line) > 200 or min(len(line), len(pending)) >= 45
        ):
            yield pending
            pending = ""
        pending = (pending + " " + line).strip()
    if pending:
        yield pending


def abrupt(samples):
    # The streaming decoder can append digital silence after a cut-off syllable.
    # Compare the last audible 10 ms to the next 10 ms, ignoring padded silence.
    x = samples.astype(np.float32) / 32768
    if len(x) < 2400:
        return True
    levels = np.sqrt(np.mean(x[: len(x) // 240 * 240].reshape(-1, 240) ** 2, axis=1))
    audible = np.flatnonzero(levels > 0.0004)
    if not audible.size:
        return True
    last = audible[-1]
    return levels[last] > 0.012 or (
        last > 0 and levels[last - 1] > 0.07 and levels[last] < 0.003
    )


async def speech(http, line):
    for attempt in range(3):
        response = await http.post("/speak", json={"text": line})
        response.raise_for_status()
        samples = np.frombuffer(response.content, dtype="<i2")
        if abrupt(samples):
            continue
        # Remove residual edge clicks without fading the first consonant.
        out = samples.copy()
        ramp = np.linspace(0, 1, 96)
        out[:96] = out[:96] * ramp
        out[-96:] = out[-96:] * ramp[::-1]
        return out.tobytes()
    raise ValueError("Unclean speech ending after three attempts")


def stamp(t):
    m, ms = divmod(round(t * 1000), 60000)
    return f"{m // 60:02}:{m % 60:02}:{ms // 1000:02},{ms % 1000:03}"


sink = None


async def frame(uid: str, request: Request):
    if (
        not sink
        or uid != sink[0]
        or request.headers.get("origin") != "http://127.0.0.1:8081"
    ):
        raise HTTPException(403)
    await sink[1](await request.body())
    return {}


async def movie(page, folder, job, pcm, rows):
    await page.evaluate(
        "args=>window.prepareMovie(args)",
        dict(audio=base64.b64encode(pcm).decode(), rows=rows),
    )
    count = len(pcm) // 1600
    enc = await asyncio.create_subprocess_exec(
        "ffmpeg",
        "-nostdin",
        "-loglevel",
        "error",
        "-f",
        "image2pipe",
        "-framerate",
        "30",
        "-vcodec",
        "mjpeg",
        "-i",
        "pipe:0",
        "-i",
        "Matthew.wav",
        "-c:v",
        "libx264",
        "-threads",
        "6",
        "-preset",
        "veryfast",
        "-crf",
        "17",
        "-pix_fmt",
        "yuv420p",
        "-c:a",
        "aac",
        "-b:a",
        "160k",
        "-movflags",
        "+faststart",
        "Matthew.mp4",
        cwd=folder,
        stdin=-1,
    )
    global sink
    sent = 0

    async def write(data):
        nonlocal sent
        if not sent:
            (folder / "cover.jpg").write_bytes(data)
        enc.stdin.write(data)
        await enc.stdin.drain()
        sent += 1
        job["progress"] = round(20 + 79 * sent / count)

    sink = (job["id"], write)
    try:
        for first in range(0, count, 20):
            if job["status"] == "Cancelling":
                return
            end = min(count, first + 20)
            await page.evaluate(
                "args=>window.movieFrames(args)",
                dict(first=first, end=end, id=job["id"]),
            )
            if sent != end:
                raise RuntimeError("Missing frames")
        enc.stdin.close()
        if await enc.wait():
            raise RuntimeError("Video encoding failed")
    finally:
        sink = None
        if enc.returncode is None:
            enc.kill()
            await enc.wait()
        await page.evaluate("delete window.movieFrames")


studio_root = Path("/tmp/pro")


def wide_available():
    return all(
        (studio_root / f).is_file()
        for f in ("ready", "modnet.onnx", "rooms.png", "portrait.jpg")
    )


def scene_image(body, pcm):
    if "portrait" not in body:
        return None
    encoded = body["portrait"]
    if pcm is None or not isinstance(encoded, str) or len(encoded) > 700000:
        raise HTTPException(422, "Expected a scene portrait with recorded speech")
    from io import BytesIO
    from PIL import Image

    try:
        data = base64.b64decode(encoded, validate=True)
        with Image.open(BytesIO(data), formats=["JPEG"]) as image:
            if image.size != (640, 640):
                raise ValueError()
            image.load()
    except (ValueError, OSError, Image.DecompressionBombError):
        raise HTTPException(422, "Expected a 640 square JPEG")
    return data


def narration_pcm(body):
    """Only accept bounded mono 16 kHz signed PCM for the portrait renderer."""
    if "pcm16" not in body:
        return None
    value = body["pcm16"]
    if (
        body.get("profile") != "wide"
        or body.get("video") is not True
        or not isinstance(value, str)
        or len(value) > 1280000
    ):
        raise HTTPException(
            422, "Use up to 30 seconds of mono 16 kHz PCM for wide video"
        )
    try:
        pcm = base64.b64decode(value, validate=True)
    except ValueError:
        raise HTTPException(422, "Bad audio encoding")
    if not 1280 <= len(pcm) <= 960000 or len(pcm) % 2:
        raise HTTPException(422, "Invalid PCM length")
    return pcm


async def studio_job(folder, job, text):
    # Load the larger voice model and the diffusion model sequentially.
    start = time.monotonic()
    audio = (folder / "Matthew.wav").resolve()
    wide = job["profile"] == "wide"

    async def run(*args, script=None):
        process = await asyncio.create_subprocess_exec(
            *args,
            cwd=studio_root,
            start_new_session=True,
            stdin=-1,
            stdout=-1,
            env={
                **os.environ,
                "PYTHONPATH": "packages",
                "HF_HUB_OFFLINE": "1",
                "PYTORCH_CUDA_ALLOC_CONF": "expandable_segments:True",
            },
        )
        try:
            if script:
                process.stdin.write(script.encode())
            process.stdin.close()
            while True:
                if job["status"] == "Cancelling":
                    return False
                try:
                    line = await asyncio.wait_for(process.stdout.readline(), 0.5)
                except TimeoutError:
                    continue
                if not line:
                    break
                cols = line.split()
                if wide and len(cols) == 3 and cols[0] == b"wide":
                    job["progress"] = round(74 + 24 * int(cols[1]) / int(cols[2]))
                if len(cols) == 4 and cols[0].isdigit() and cols[1].isdigit():
                    job["progress"] = round(
                        30 + (43 if wide else 68) * int(cols[0]) / int(cols[1])
                    )
            if await process.wait():
                raise RuntimeError("Studio process failed")
            return job["status"] != "Cancelling"
        finally:
            if process.returncode is None:
                try:
                    os.killpg(process.pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass
                await process.wait()

    if isinstance(text, tuple):
        text, portrait = text
        (folder / "reference.jpg").write_bytes(portrait)
    supplied = isinstance(text, bytes)
    if supplied:
        with wave.open(str(audio), "wb") as w:
            w.setparams((1, 2, 16000, 0, "NONE", "NONE"))
            w.writeframes(text)
    else:
        job.update(status="Speaking", progress=2)
        if not await run(
            sys.executable,
            str(Path(__file__).with_name("narrator.py").resolve()),
            str(audio),
            script=text,
        ):
            return
    with wave.open(str(audio), "rb") as w:
        duration = w.getnframes() / w.getframerate()
    if not supplied:
        (folder / "Matthew.srt").write_text(
            f"1\n00:00:00,240 --> {stamp(duration - 0.45)}\n{text}\n"
        )
    voice = time.monotonic()
    job.update(
        status="Rendering",
        seconds=round(duration, 3),
        voice=round(voice - start, 2),
        progress=30,
    )
    if not await run(
        sys.executable,
        str(Path(__file__).with_name("studio.py").resolve()),
        str(audio),
        *(["640", "640"] if wide else []),
    ):
        return
    if supplied:
        # The Mac uses the original full-rate WAV and composites all requested views.
        job.update(
            status="Ready",
            progress=100,
            files=["Matthew.mp4"],
            render=round(time.monotonic() - voice, 2),
            total=round(time.monotonic() - start, 2),
        )
        return
    if wide:
        job.update(progress=74)
        output = audio.with_suffix(".mp4")
        raw = audio.with_name("portrait.mp4")
        output.replace(raw)
        if not await run(
            sys.executable,
            str(Path(__file__).with_name("wide.py").resolve()),
            str(raw),
            str(output),
            "--zoom",
            str(job["zoom"]),
            "--room",
            "rooms.png",
            "--model",
            "modnet.onnx",
        ):
            return
        raw.unlink()
    if not await run(
        "ffmpeg",
        "-loglevel",
        "error",
        "-ss",
        "0.28",
        "-i",
        str(audio.with_suffix(".mp4")),
        "-frames:v",
        "1",
        str(audio.with_name("cover.jpg")),
    ):
        return
    job.update(
        status="Ready",
        progress=100,
        files=["Matthew.mp4", "cover.jpg", "Matthew.wav", "Matthew.srt"],
        render=round(time.monotonic() - voice, 2),
        total=round(time.monotonic() - start, 2),
    )


async def generate(page, engine, folder, job, lines):
    start = time.monotonic()
    pcm = bytearray(12000)
    rows = []
    job.update(status="Speaking")
    async with httpx.AsyncClient(base_url=engine, timeout=90) as http:
        for i, line in enumerate(lines):
            if job["status"] == "Cancelling":
                return
            reply = len(pcm) / 48000
            pcm.extend(await speech(http, line))
            rows.append(dict(line=line, reply=reply, end=len(pcm) / 48000))
            pcm.extend(bytes(7200))
            job["progress"] = round((20 if job["video"] else 99) * (i + 1) / len(lines))
    pcm.extend(bytes(9600 + (-len(pcm)) % 1600))
    with wave.open(str(folder / "Matthew.wav"), "wb") as out:
        out.setparams((1, 2, 24000, 0, "NONE", "NONE"))
        out.writeframes(pcm)
    (folder / "Matthew.srt").write_text(
        "".join(
            f"{i}\n{stamp(r['reply'])} --> {stamp(r['end'])}\n{r['line']}\n\n"
            for i, r in enumerate(rows, 1)
        )
    )
    voice = time.monotonic()
    job.update(seconds=round(len(pcm) / 48000, 3), voice=round(voice - start, 2))
    files = ["Matthew.wav", "Matthew.srt"]
    if job["video"]:
        if job["status"] == "Cancelling":
            return
        job.update(status="Rendering")
        await movie(page, folder, job, pcm, rows)
        if job["status"] == "Cancelling":
            return
        files = ["Matthew.mp4", "cover.jpg"] + files
        job.update(render=round(time.monotonic() - voice, 2))
    if job["status"] != "Cancelling":
        job.update(
            status="Ready",
            progress=100,
            files=files,
            total=round(time.monotonic() - start, 2),
        )


def install(public, secret, page, engine, live, before_render=None):
    root = Path("exports")
    root.mkdir(mode=0o700, exist_ok=True)
    jobs = {}
    for path in sorted(root.glob("*/job.json"), key=lambda p: p.stat().st_mtime):
        job = json.loads(path.read_text())
        if job["id"] == path.parent.name and job["status"] == "Ready":
            jobs[job["id"]] = job
    queue = asyncio.Queue()

    def busy():
        return any(
            j["status"] not in ("Ready", "Failed", "Cancelled") for j in jobs.values()
        )

    async def auth(request: Request):
        if not hmac.compare_digest(
            request.headers.get("authorization", "").encode(),
            ("Bearer " + secret).encode(),
        ):
            raise HTTPException(401)

    api = APIRouter(prefix="/jobs", dependencies=[Depends(auth)])

    @api.get("")
    async def listing():
        return dict(
            jobs=list(jobs.values()),
            live=live(),
            busy=busy(),
            studio=(studio_root / "ready").is_file(),
            wide=wide_available(),
            pcm16=True,
            scenePortrait=True,
        )

    @api.post("", status_code=202)
    async def submit(body: dict):
        pcm = narration_pcm(body)
        portrait = scene_image(body, pcm)
        text = "Recorded narration" if pcm is not None else body.get("text")
        if (
            not isinstance(text, str)
            or not text.strip()
            or len(text) > 3000
            or type(body.get("video")) is not bool
        ):
            raise HTTPException(422, "Enter 1–3000 characters and choose a format")
        profile = body.get("profile", "wide" if body["video"] else "classic")
        if body["video"] and (profile == "classic" or body.get("engine") == "3d"):
            raise HTTPException(422, "3D video is disabled. Use wide or studio.")
        if profile not in ("classic", "studio", "wide"):
            raise HTTPException(422, "Unknown profile")
        zoom = body.get("zoom", 1.12)
        if profile == "wide":
            if type(zoom) not in (float, int) or not 1 <= zoom <= 1.3:
                raise HTTPException(422, "Use zoom 1 to 1.3")
            if not wide_available():
                raise HTTPException(503, "Widescreen models are offline")
        if profile in ("studio", "wide"):
            if not (studio_root / "ready").is_file():
                raise HTTPException(503, "Studio models are offline")
            if not body["video"] or len(text) > 260:
                raise HTTPException(
                    422, "Studio requires video and up to 260 characters"
                )
        lines = list(split(text))
        if len(lines) > 50:
            raise HTTPException(422, "Use up to 50 sentences")
        token = body.get("requestId")
        if token is not None:
            if not isinstance(token, str) or not re.fullmatch(r"[a-f0-9]{32}", token):
                raise HTTPException(422, "Invalid request ID")
            for old in jobs.values():
                if old.get("requestId") == token:
                    return old
        if len(jobs) >= 40:
            raise HTTPException(429, "Remove earlier jobs first")
        if live():
            raise HTTPException(409, "End the conversation first")
        uid = uuid.uuid4().hex
        jobs[uid] = dict(
            id=uid,
            requestId=token,
            title=text.strip()[:64],
            profile=profile,
            zoom=zoom if profile == "wide" else None,
            video=body["video"],
            status="Queued",
            files=[],
            progress=0,
        )
        queue.put_nowait(
            (
                uid,
                ((pcm, portrait) if portrait else pcm)
                if pcm is not None
                else text.strip()
                if profile in ("studio", "wide")
                else list(phrases(lines)),
            )
        )
        return jobs[uid]

    @api.get("/{uid}/{name}")
    async def download(uid: str, name: str):
        if name not in jobs.get(uid, {}).get("files", []):
            raise HTTPException(404)
        return FileResponse(
            root / uid / name,
            filename=name,
            headers={"Cache-Control": "private, no-store"},
        )

    @api.delete("/{uid}")
    async def remove(uid: str):
        if uid not in jobs:
            raise HTTPException(404)
        job = jobs[uid]
        if job["status"] in ("Ready", "Failed", "Cancelled", "Queued"):
            jobs.pop(uid)
            shutil.rmtree(root / uid, ignore_errors=True)
        else:
            job["status"] = "Cancelling"
        return {}

    async def worker():
        while True:
            uid, lines = await queue.get()
            job = jobs.get(uid)
            try:
                if not job:
                    continue
                folder = root / uid
                folder.mkdir()
                if before_render:
                    await before_render()
                async with asyncio.timeout(1800):
                    if job["profile"] in ("studio", "wide"):
                        await studio_job(folder, job, lines)
                    else:
                        await generate(page, engine, folder, job, lines)
                if job["status"] == "Ready":
                    tmp = folder / "job.tmp"
                    tmp.write_text(json.dumps(job))
                    tmp.replace(folder / "job.json")
            except Exception as exc:
                print("Generation failed", type(exc).__name__, str(exc)[:160])
                job.update(status="Failed")
            finally:
                if job and job["status"] == "Cancelling":
                    job.update(status="Cancelled")
                if job and job["status"] != "Ready":
                    shutil.rmtree(root / uid, ignore_errors=True)
                queue.task_done()

    public.include_router(api)
    return busy, asyncio.create_task(worker())
