"""Dedicated Chromium profile shared only by Fewzen sign-in and signed-in calls."""
import asyncio
import contextlib
import fcntl
import os
import sys
from pathlib import Path
from types import SimpleNamespace

PROFILE = Path("/profile/chromium")


def lock_profile():
    lock = (PROFILE.parent / ".lock").open("a")
    try:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        raise RuntimeError("Close the other Fewzen call or sign-in first.") from None
    return lock


class SavedProfile:
    def __init__(self, *, prefix):
        if prefix != "pw-profile_" or not PROFILE.is_dir():
            raise RuntimeError("Missing Fewzen profile. Run option 6 first.")
        self.name = str(PROFILE)

    def cleanup(self):
        pass  # The volume survives the disposable meeting container.


def use_profile():
    # Joinly 0.5.4 creates its profile via this module-local dependency.
    from joinly.providers.browser import browser_session
    browser_session.tempfile = SimpleNamespace(TemporaryDirectory=SavedProfile)
    session = browser_session.BrowserSession
    original_exit = session.__aexit__

    async def close(self, *exc):
        # Flush Chromium's profile before Joinly terminates the process.
        with contextlib.suppress(Exception):
            async with asyncio.timeout(4):
                cdp = await self._pw_browser.new_browser_cdp_session()
                await cdp.send("Browser.close")
                await self._proc.wait()
        await original_exit(self, *exc)

    session.__aexit__ = close


async def login():
    from joinly.providers.browser.devices.virtual_display import VirtualDisplay
    from playwright.async_api import async_playwright

    os.umask(0o077)
    PROFILE.mkdir(exist_ok=True)
    password = Path("/tmp/screen-password")
    password.write_text(sys.stdin.readline().strip() + "\n")
    env = os.environ.copy()
    async with VirtualDisplay(env=env), async_playwright() as pw:
        # Launch Chromium directly. Playwright only supplies the executable path.
        browser = await asyncio.create_subprocess_exec(
            pw.chromium.executable_path, f"--user-data-dir={PROFILE}",
            "--no-sandbox", "--disable-dev-shm-usage", "--no-first-run",
            "--disable-save-password-bubble", "--window-size=1280,720",
            "--window-position=0,0", "--ozone-platform=x11",
            "https://accounts.google.com/ServiceLogin?continue=https%3A%2F%2Fmeet.google.com%2F",
            env=env, stdin=asyncio.subprocess.DEVNULL, stderr=asyncio.subprocess.DEVNULL)
        vnc = await asyncio.create_subprocess_exec(
            "x11vnc", "-display", env["DISPLAY"], "-rfbport", "5900",
            "-passwdfile", "rm:" + str(password), "-forever", "-noshared",
            "-noclipboard", "-quiet", stdout=asyncio.subprocess.PIPE,
            stdin=asyncio.subprocess.DEVNULL, stderr=asyncio.subprocess.DEVNULL)
        try:
            line = await asyncio.wait_for(vnc.stdout.readline(), 15)
            if not line.startswith(b"PORT=") or browser.returncode is not None:
                raise RuntimeError("Failed to start the sign-in display.")
            print("READY", flush=True)
            reader = asyncio.StreamReader()
            transport, _ = await asyncio.get_running_loop().connect_read_pipe(
                lambda: asyncio.StreamReaderProtocol(reader), sys.stdin)
            try:
                result = await asyncio.wait_for(reader.readline(), 900)
            finally:
                transport.close()
        finally:
            for proc in (vnc, browser):
                if proc.returncode is None:
                    proc.terminate()
                try:
                    await asyncio.wait_for(proc.wait(), 5)
                except TimeoutError:
                    proc.kill()
                    await proc.wait()
                    if proc is browser:
                        raise RuntimeError("Chromium could not save the profile.")
        if result.strip() != b"done" or not (PROFILE / "Default").is_dir():
            raise SystemExit(1)


if __name__ == "__main__":
    with lock_profile():
        asyncio.run(login())
