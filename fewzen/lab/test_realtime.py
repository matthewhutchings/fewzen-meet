"""Exercise the local video and sound together in Chrome using synthetic speech."""

from playwright.sync_api import sync_playwright
import sys, time


def wait(page, cond, timeout=45):
    limit = time.monotonic() + timeout
    while time.monotonic() < limit:
        if page.evaluate(cond):
            return
        page.wait_for_timeout(75)
    raise RuntimeError(cond + " · " + page.inner_text("#latency"))


with sync_playwright() as pw:
    browser = pw.chromium.launch(channel="chrome", args=["--mute-audio"])
    p = browser.new_page()
    errors = []
    p.on("pageerror", lambda e: errors.append(str(e)))
    p.goto(sys.argv[1])
    p.wait_for_selector("#results button")
    engine = "trained" if "--trained" in sys.argv[2:] else "performance"
    if "--adaptive" in sys.argv[2:]:
        engine = "adaptive"
    if "--restore" in sys.argv[2:]:
        engine = "restore"
    if "--stable" in sys.argv[2:]:
        engine = "stable"
    assert p.input_value("#motion") == engine
    mouths = []
    p.on(
        "request",
        lambda req: mouths.append(req.headers.get("x-fewzen-mouth", "performance"))
        if "/perform/" in req.url
        else None,
    )
    p.evaluate("""()=>{
      window.delivered=[]
      window.shown=[]
      window.audioStarts=[]
      const render=CanvasRenderingContext2D.prototype.drawImage,play=AudioBufferSourceNode.prototype.start
      CanvasRenderingContext2D.prototype.drawImage=function(...args){
        if(this.canvas.id==='talking' && args[0] instanceof ImageBitmap)shown.push(performance.now())
        return render.apply(this,args)
      }
      AudioBufferSourceNode.prototype.start=function(t,...args){
        audioStarts.push([t,this.buffer.duration])
        return play.call(this,t,...args)
      }
      const decode=window.createImageBitmap
      window.createImageBitmap=async(...args)=>{
        const result=await decode(...args)
        delivered.push(performance.now())
        return result
      }
    }""")
    # A stop must discard queued frames and free the renderer for a new line.
    p.fill(
        "#script",
        "Today we need to talk about the first meeting and the changes for Friday morning.",
    )
    p.click("#audition")
    p.wait_for_selector("#talking:visible")
    p.click("#stopAudio")
    assert p.is_hidden("#talking")
    for mode, line in [
        ("business", "Could we move the meeting to Friday?"),
        (
            "business",
            "Morning, Ben. Can you hear me okay? Before we move on, could you walk me through the numbers from last week?",
        ),
        ("relaxed", "What time would be good for you?"),
        ("studio", "Maybe we could meet on Monday, or Tuesday afternoon."),
    ]:
        p.click(f"[data-mode={mode}]")
        p.fill("#script", line)
        p.evaluate("()=>{shown=[]; delivered=[]; audioStarts=[]}")
        p.click("#audition")
        wait(p, "labPlayer.playing")
        wait(p, "document.querySelector('#stopAudio').disabled")
        stats = p.evaluate("""()=>{
          const gaps=audioStarts.slice(1).map(([t],i)=>t-audioStarts[i][0]-audioStarts[i][1])
          return {received:delivered.length,painted:shown.length,audio:audioStarts.reduce((s,x)=>s+x[1],0),gap:Math.round(1000*Math.max(0,...gaps)),maxFrameInterval:Math.round(Math.max(...shown.slice(1).map((t,i)=>t-shown[i])))}
        }""")
        print(mode, p.inner_text("#latency"), stats, flush=True)
        assert stats["received"] == round(stats["audio"] * 25 + 0.49999)
        assert stats["painted"] >= 0.95 * stats["received"] and stats["gap"] <= 15
    assert mouths and set(mouths) == {engine}, mouths
    assert not errors, errors
    browser.close()
