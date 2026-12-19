"""Local smoke test using Chrome's fake microphone and a synthetic question."""

import subprocess
import sys
import tempfile
from pathlib import Path

from playwright.sync_api import Page, sync_playwright


def check(page: Page, condition: str, timeout: int = 8000) -> None:
    """Wait for a condition without disabling the page content security policy."""
    for _ in range(timeout // 100):
        if page.evaluate(condition):
            return
        page.wait_for_timeout(100)
    raise AssertionError(condition + " " + page.inner_text("article"))


def preview(url: str) -> None:
    """Check both animations and both ways of asking a question."""
    with tempfile.TemporaryDirectory() as folder, sync_playwright() as pw:
        audio = Path(folder) / "question.aiff"
        wav = audio.with_suffix(".wav")
        subprocess.run(
            [
                "say",
                "-v",
                "Daniel",
                "-o",
                str(audio),
                "Can you hear me? What is the capital of France?",
            ],
            check=True,
        )
        subprocess.run(
            [
                "ffmpeg",
                "-loglevel",
                "error",
                "-i",
                str(audio),
                "-ar",
                "16000",
                "-ac",
                "1",
                str(wav),
            ],
            check=True,
        )
        browser = pw.chromium.launch(
            channel="chrome",
            args=[
                "--use-fake-device-for-media-stream",
                "--use-fake-ui-for-media-stream",
                f"--use-file-for-fake-audio-capture={wav}%noloop",
                "--mute-audio",
            ],
        )
        page = browser.new_page()
        page.goto(url)
        page.click("[data-mode=orb]")
        check(page, "orb.getContext('2d').getImageData(5,5,1,1).data[3]===255")
        assert page.locator("#nod").is_disabled()
        print("orb rendered")
        for name in ("business", "studio", "relaxed"):
            page.click(f"[data-mode={name}]")
            check(page, "idle.currentTime>0.2 && nodClip.readyState>=2")
            assert page.evaluate("idle.videoWidth * 9 === idle.videoHeight * 16")
            page.click("#nod")
            check(page, "nodClip.currentTime>0.2 && nodClip.style.opacity==='1'")
            check(page, "nodClip.ended")
            print(name, "played both clips")
        page.click("#mic")
        page.wait_for_selector(".recording", timeout=15000)
        page.wait_for_timeout(3500)
        page.click("#mic")
        check(page, "!mic.disabled && !mic.classList.contains('recording')", 90000)
        assert "Paris" in page.locator("#log p").last.inner_text(), page.inner_text(
            "article"
        )
        page.click("[data-mode=business]")
        assert "Paris" not in page.inner_text("article")
        page.fill("form input", "What is two plus two? Answer with one digit.")
        page.click("form button")
        check(page, "!mic.disabled", 60000)
        assert "4" in page.locator("#log p").last.inner_text(), page.inner_text(
            "article"
        )
        print("Microphone, transcription, context reset and typed replies passed.")
        browser.close()


if __name__ == "__main__":
    preview(sys.argv[1])
