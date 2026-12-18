"""Local Joinly 0.5.4 worker. No HTTP server or credentials in the container."""
import asyncio
import contextlib
import json
import re
import sys
from pathlib import Path


def camera_script(template):
    # Keep Joinly’s virtual MediaStream and FFT input, replacing only its drawing loop.
    start = template.index("function draw()")
    end = template.index("camTrack = c.captureStream", start)
    orb = Path(__file__).with_name("orb.js").read_text()
    frame = orb + """
    let strength=0;
    function draw(){
        strength=Math.max(strength*.87,Math.min(1,Math.max(...bands)*120));
        bands.fill(0);
        fewzenFrame(ctx,W,H,performance.now()/900,strength,status);
        requestAnimationFrame(draw);
    }
    requestAnimationFrame(draw);
    """
    return template[:start] + frame.replace("{", "{{").replace("}", "}}") + template[end:]


def emit(event, **data):
    print(json.dumps(dict(event=event, **data)), flush=True)


async def serve(room, link):
    from joinly.types import SpeechInterruptedError
    await room.join_meeting(link, "Fewzen AI")
    page = room._meeting_provider._page
    leave_button = page.get_by_role("button", name=re.compile("leave", re.I)).first
    await leave_button.wait_for(state="visible", timeout=120000)
    for label in ("turn on camera", "turn on microphone"):
        button = page.get_by_role("button", name=re.compile(label, re.I)).first
        if await button.is_visible():
            await button.click(timeout=3000)
    seen = set()

    async def capture():
        for seg in room.transcript.segments:
            if seg in seen:
                continue
            seen.add(seg)
            emit("voice.text" if seg.role.value == "assistant" else "user.message",
                 speaker=seg.speaker or "Participant", text=seg.text, start=seg.start)

    unsubscribe = room.subscribe("segment", capture)
    reader = asyncio.StreamReader()
    transport, _ = await asyncio.get_running_loop().connect_read_pipe(
        lambda: asyncio.StreamReaderProtocol(reader), sys.stdin)
    emit("ready")
    try:
        await capture()
        while not page.is_closed():
            try:
                line = await asyncio.wait_for(reader.readline(), 3)
            except asyncio.TimeoutError:
                if not await leave_button.is_visible():
                    break
                continue
            if not line:
                break
            cmd = json.loads(line)
            if cmd["type"] == "leave":
                break
            if cmd["type"] == "thinking":
                await room.set_animation("thinking")
            if cmd["type"] == "say":
                await room.set_animation(None)
                with contextlib.suppress(SpeechInterruptedError):
                    await room.speak_text(cmd["text"][:600])
                await capture()
                emit("spoken")
    finally:
        transport.close()
        unsubscribe()
        await capture()
        with contextlib.suppress(Exception):
            await room.leave_meeting()
        await capture()


async def main():
    from joinly.container import SessionContainer
    from joinly.providers.browser import camera_feed
    from joinly.settings import Settings, set_settings
    camera_feed._CAMERA_OVERRIDE_TEMPLATE = camera_script(camera_feed._CAMERA_OVERRIDE_TEMPLATE)
    set_settings(Settings(name="Fewzen AI", language="en", stt="whisper", tts="kokoro"))
    link = sys.stdin.readline().strip()
    if not re.fullmatch(r"https://meet\.google\.com/[a-z]{3}-[a-z]{4}-[a-z]{3}", link):
        raise ValueError("Use a standard Google Meet link")
    async with SessionContainer() as room:
        emit("joining")
        await serve(room, link)


if __name__ == "__main__":
    asyncio.run(main())
