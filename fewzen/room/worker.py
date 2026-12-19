"""Local Joinly 0.5.4 worker. No HTTP server or credentials in the container."""
import asyncio
import contextlib
import json
import os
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


async def join_google_meet(controller, page, url, name, passcode=None):
    """Support guest fields labelled by accessible name as well as placeholder."""
    from playwright.async_api import TimeoutError as PlaywrightTimeout

    await page.goto(url, wait_until="domcontentloaded", timeout=30000)
    label = re.compile(r"\bname\b", re.I)
    field = page.get_by_role("textbox", name=label).or_(
        page.get_by_placeholder(label)
    ).and_(page.locator("input:visible"))
    blocked = page.get_by_text(re.compile(r"you (?:can['’]t|cannot) join this video call", re.I))
    button = page.get_by_role(
        "button", name=re.compile(r"^(ask to join|join now|join|request to join)$", re.I)
    )
    profile = os.environ.get("FEWZEN_PROFILE") == "1"
    try:
        choices = field.or_(blocked)
        if profile:
            choices = choices.or_(button).or_(page.locator('input[type="email"]:visible'))
        await choices.first.wait_for(state="visible", timeout=30000)
        if await blocked.first.is_visible():
            emit("blocked")
            raise RuntimeError("Google Meet refused guest access before any admission request.")
        if profile:
            if await field.first.is_visible() or not await button.first.is_visible():
                emit("loginRequired")
                raise RuntimeError("Saved Google login unavailable.")
        else:
            await field.fill(name, timeout=5000)
    except PlaywrightTimeout as exc:
        if profile:
            emit("loginRequired")
            raise RuntimeError("Could not confirm a signed-in Meet session.") from exc
        raise RuntimeError(
            "Meet did not show a guest name field. Check the link in a signed-out "
            "browser and confirm the meeting allows guests."
        ) from exc
    await button.click(timeout=10000)
    emit("clicked")
    if not await controller._check_joined(page):
        raise RuntimeError("Meet did not confirm the admission request.")
    if not await page.get_by_role("button", name=re.compile("leave", re.I)).first.is_visible():
        emit("waiting")
    await controller._setup_active_speaker_observer(page)


async def main():
    from joinly.container import SessionContainer
    from joinly.providers.browser import camera_feed
    from joinly.providers.browser.platforms.google_meet import GoogleMeetBrowserPlatformController
    from joinly.settings import Settings, set_settings
    camera_feed._CAMERA_OVERRIDE_TEMPLATE = camera_script(camera_feed._CAMERA_OVERRIDE_TEMPLATE)
    GoogleMeetBrowserPlatformController.join = join_google_meet
    if os.environ.get("FEWZEN_PROFILE") == "1":
        from account import lock_profile, use_profile
        profile_lock = lock_profile()
        use_profile()
    set_settings(Settings(name="Fewzen AI", language="en", stt="whisper", tts="kokoro"))
    link = sys.stdin.readline().strip()
    if not re.fullmatch(r"https://meet\.google\.com/[a-z]{3}-[a-z]{4}-[a-z]{3}", link):
        raise ValueError("Use a standard Google Meet link")
    async with SessionContainer() as room:
        emit("joining")
        await serve(room, link)


if __name__ == "__main__":
    asyncio.run(main())
