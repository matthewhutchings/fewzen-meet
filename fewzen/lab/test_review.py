"""Exercise the review controls with test scores isolated from the user's file."""

import json
import sys
from playwright.sync_api import expect, sync_playwright

with sync_playwright() as pw:
    b = pw.chromium.launch(channel="chrome", args=["--mute-audio"])
    p = b.new_page()
    errors = []
    p.on("pageerror", lambda e: errors.append(str(e)))
    saved = {}

    def scores(route):
        report = route.fetch().json()
        report["ratings"] = saved
        route.fulfill(json=report)

    def record(route):
        data = json.loads(route.request.post_data)
        saved[data["key"]] = data["value"]
        route.fulfill(status=200, body="Saved")

    p.route("**/results.json", scores)
    p.route("**/rate", record)
    p.goto(sys.argv[1])
    p.wait_for_selector("#results button")
    assert p.input_value("#speaker") == "fable"
    p.click("#review summary")
    p.check("#slow")
    v = p.locator("#review video")
    v.evaluate("v=>v.play()")
    p.wait_for_timeout(500)
    assert v.evaluate("v=>v.currentTime>0 && v.playbackRate===0.5")
    v.evaluate("v=>v.pause()")
    p.locator("#mouthRatings select").last.select_option("2")
    p.wait_for_selector("#saved:text('Rating saved')")
    assert saved["mouth-rig-tongue"] == 2
    if p.locator("#chuckleReview").is_visible():
        p.click("#chuckleReview summary")
        chuckle = p.locator("#chuckleReview video")
        expect(chuckle).to_have_js_property("paused", True)
        p.check("#chuckleSlow")
        chuckle.evaluate("v=>v.play()")
        p.wait_for_timeout(500)
        assert chuckle.evaluate("v=>v.currentTime>0 && v.playbackRate===0.5")
        p.click("#chuckleReview summary")
        expect(chuckle).to_have_js_property("paused", True)
    if p.locator("#stableReview").is_visible():
        p.click("#stableReview summary")
        p.check("#stableSlow")
        stable = p.locator("#stableReview video")
        stable.evaluate("v=>v.play()")
        p.wait_for_timeout(500)
        assert stable.evaluate("v=>v.currentTime>0 && v.playbackRate===0.5")
        p.click("#stableReview summary")
        expect(stable).to_have_js_property("paused", True)
    if p.locator("#restoreReview").is_visible():
        p.click("#restoreReview summary")
        p.check("#restoreSlow")
        restored = p.locator("#restoreReview video")
        restored.evaluate("v=>v.play()")
        p.wait_for_timeout(500)
        assert restored.evaluate("v=>v.currentTime>0 && v.playbackRate===0.5")
        restored.evaluate("v=>v.pause()")
        if p.locator("#evaluation").is_visible():
            report = b.new_page(viewport={"width": 360, "height": 800})
            report.goto(p.url.split("#")[0].rstrip("/") + "/evaluation")
            assert report.locator("tr.active").inner_text().startswith("Stable")
            assert report.locator("details tbody tr").count() == 9
            assert report.evaluate("document.documentElement.scrollWidth <= 360")
            report.close()
        p.click("#restoreReview summary")
    if p.locator("#flashReview").is_visible():
        p.click("#flashReview summary")
        p.check("#flashSlow")
        pro = p.locator("#flashReview video")
        pro.evaluate("v=>v.play()")
        p.wait_for_timeout(500)
        assert pro.evaluate("v=>v.currentTime>0 && v.playbackRate===0.5")
        p.get_by_label("Right · Pro teeth").select_option("4")
        p.wait_for_timeout(150)
        assert saved["mouth-flashhead-teeth"] == 4
        p.click("#flashReview summary")
        expect(pro).to_have_js_property("paused", True)
        p.uncheck("#slow")
    if p.locator("#trainedReview").is_visible():
        p.click("#trainedReview summary")
        p.check("#trainedSlow")
        trained = p.locator("#trainedReview video")
        trained.evaluate("v=>v.play()")
        p.wait_for_timeout(500)
        assert trained.evaluate("v=>v.currentTime>0 && v.playbackRate===0.5")
        with p.expect_response("**/rate"):
            p.get_by_label("Right · trained teeth").select_option("4")
        assert saved["mouth-trained-teeth"] == 4
        p.click("#trainedReview summary")
        expect(trained).to_have_js_property("paused", True)
    if p.locator("#adaptiveReview").is_visible():
        p.click("#adaptiveReview summary")
        p.check("#adaptiveSlow")
        comparison = p.locator("#adaptiveReview video")
        comparison.evaluate("v=>v.play()")
        p.wait_for_timeout(500)
        assert comparison.evaluate("v=>v.currentTime>0 && v.playbackRate===0.5")
        left = (
            "fixed"
            if comparison.get_attribute("src") == "/adaptive-review.mp4"
            else "adaptive"
        )
        assert p.locator("#adaptiveRatings td").first.inner_text() == "Left"
        with p.expect_response("**/rate"):
            p.get_by_label("Blind Left teeth").select_option("5")
        expect(p.locator("#mouthSaved")).to_contain_text("Rating saved")
        assert saved[f"mouth-{left}-teeth"] == 5
        p.click("#revealMouth")
        title = "Trained" if left == "fixed" else "Adaptive"
        assert p.locator("#adaptiveRatings td").first.inner_text() == "Left · " + title
        assert p.get_by_label("Blind Left teeth").input_value() == "5"
        p.click("#adaptiveReview summary")
        expect(comparison).to_have_js_property("paused", True)
    p.uncheck("#blind")
    p.locator("#results tr").filter(has_text="Fable").locator("select").select_option(
        "3"
    )
    p.wait_for_timeout(150)
    assert saved["0-fable"] == 3
    p.select_option("#line", "1")
    assert (
        p.locator("#results tr")
        .filter(has_text="Fable")
        .locator("select")
        .input_value()
        == "Rate"
    )
    p.reload()
    p.wait_for_selector("#results button")
    assert all(s.input_value() == "Rate" for s in p.locator("#results select").all())
    p.uncheck("#blind")
    assert (
        p.locator("#results tr")
        .filter(has_text="Fable")
        .locator("select")
        .input_value()
        == "3"
    )
    assert p.locator("#mouthRatings select").last.input_value() == "2"
    if "mouth-flashhead-teeth" in saved:
        assert p.get_by_label("Right · Pro teeth").input_value() == "4"
    if "mouth-trained-teeth" in saved:
        assert p.get_by_label("Right · trained teeth").input_value() == "4"
    if p.locator("#adaptiveReview").is_visible():
        p.click("#adaptiveReview summary")
        assert all(
            s.input_value() == "Rate"
            for s in p.locator("#adaptiveRatings select").all()
        )
        p.click("#revealMouth")
        row = p.locator("#adaptiveRatings tr").filter(has_text=title)
        assert row.locator("select").nth(1).input_value() == "5"
    assert not errors, errors
    print(
        "Review playback, half speed, ratings, line changes and blind reshuffle passed."
    )
    b.close()
