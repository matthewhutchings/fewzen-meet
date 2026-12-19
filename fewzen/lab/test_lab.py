"""Test voice selection, audio-driven canvas and blind comparisons in Chrome."""

from playwright.sync_api import sync_playwright
import sys
from pathlib import Path

with sync_playwright() as pw:
    b = pw.chromium.launch(channel="chrome", args=["--mute-audio"])
    p = b.new_page(viewport={"width": 1280, "height": 960})
    errors = []
    p.on("pageerror", lambda e: errors.append(str(e)))
    p.on("console", lambda m: print(m.text[:100]) if m.type == "error" else None)
    p.goto(sys.argv[1])
    p.wait_for_selector("#results button")
    assert p.locator("#results button").count() == 8
    p.click("#results button")
    p.wait_for_selector('#latency:text("Recorded sample")')
    p.wait_for_timeout(250)
    assert p.evaluate("labPlayer.playing")
    assert not p.is_visible("#talking")
    p.click("#stopAudio")
    if p.is_visible("#neural"):
        p.click("#neural summary")
        p.eval_on_selector("#neural video", "v => v.play()")
        p.wait_for_timeout(300)
        assert p.eval_on_selector("#neural video", "v => v.currentTime > .1")
        p.eval_on_selector("#neural video", "v => v.pause()")
        p.click("#neural summary")
    p.uncheck("#blind")
    p.screenshot(path=".fewzen-avatar/lab/preview.png", full_page=True)
    p.click("#results button")
    p.wait_for_selector("#talking:visible")
    p.click("#stopAudio")
    for mode, voice in [
        ("business", "daniel"),
        ("studio", "george"),
        ("relaxed", "aiden"),
    ]:
        p.click(f"[data-mode={mode}]")
        p.select_option("#speaker", voice)
        p.click("#audition")
        p.wait_for_selector("#talking:visible", timeout=50000)
        first = p.evaluate("document.querySelector('#talking').toDataURL()")
        p.wait_for_timeout(400)
        assert first != p.evaluate("document.querySelector('#talking').toDataURL()")
        p.wait_for_selector("#talking", state="hidden", timeout=15000)
        print(voice, p.inner_text("#latency"))
    assert not errors, errors
    b.close()
