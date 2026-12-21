"""Offline speech engine for the Fewzen Chrome extension. Mono float32 PCM."""
import asyncio
import base64
import json
import sys
import time

import numpy as np
from joinly.services.stt.whisper import WhisperSTT
from joinly.settings import Settings, set_settings


def emit(event, **data):
    print(json.dumps(dict(event=event, **data)), flush=True)


async def main():
    set_settings(Settings(name="Fewzen AI", language="en", stt="whisper"))
    async with WhisperSTT() as stt:
        emit("loaded")
        started = None
        pending = None
        buf = bytearray()
        silent = 0
        async def transcribe():
            nonlocal silent
            data = bytes(buf)
            buf.clear()
            silent = 0
            if len(data) < 25600:
                return
            start = max(0, time.monotonic() - started - len(data) / 64000)
            async for seg in stt._transcribe(data, start):
                emit("user.message", text=seg.text, speaker="Meeting", start=seg.start)

        while line := await asyncio.to_thread(sys.stdin.readline):
            cmd = json.loads(line)
            kind = cmd["type"]
            if kind == "leave":
                if started:
                    await transcribe()
                break
            if kind in ("blocked", "clicked", "waiting"):
                emit(kind)
            if kind == "ready" and started is None:
                started = time.monotonic()
                emit("ready")
            if started is None:
                continue
            if kind == "caption" and not pending:
                emit("user.message", text=cmd["text"], speaker="Meet captions", replace=cmd.get("audio"),
                     start=time.monotonic()-started)
            elif kind == "pcm":
                data = base64.b64decode(cmd["audio"], validate=True)
                samples = np.frombuffer(data, dtype="<f4")
                if np.sqrt(np.mean(samples**2)) > 0.006:
                    silent = 0
                elif buf:
                    silent += len(data)
                else:
                    continue
                buf.extend(data)
                if silent >= 32000 or len(buf) >= 768000:
                    await transcribe()
            elif kind == "playback" and "--listen-only" not in sys.argv:
                # The Mac sends Ming audio directly to the virtual microphone.
                pending = cmd["text"]
            elif kind == "played" and pending:
                emit("voice.text", text=pending, start=time.monotonic()-started)
                pending = None
                emit("spoken")


if __name__ == "__main__":
    asyncio.run(main())
