"""Exercise the paired Chrome camera on an intercepted Meet page with a private test relay."""

import asyncio
import hashlib
import hmac
import json
import os
from pathlib import Path
import secrets
import tempfile
from playwright.async_api import async_playwright


async def run():
    with tempfile.TemporaryDirectory() as temp:
        folder = Path(temp)
        extension = folder / "extension"
        extension.mkdir()
        key = secrets.token_hex(32)
        (extension / "pair.local.json").write_text(json.dumps(key))
        queue = []
        events = []
        offered = False

        async def relay(reader, writer):
            nonlocal offered
            try:
                header = (await reader.readuntil(b"\r\n\r\n")).decode().lower()
                assert (
                    "origin: chrome-extension://gooldmjkhheedbfhdbfihnlhmombkogl"
                    in header
                )
                data = json.loads(
                    await reader.readexactly(
                        int(header.split("content-length: ")[1].split("\r")[0])
                    )
                )
                if "nonce" in data:
                    if offered:
                        return
                    offered = True
                    target = (
                        f"https://meet.google.com/abc-defg-hij#fewzen={port}-"
                        + "a" * 48
                    )
                    signature = hmac.new(
                        key.encode(), (data["nonce"] + target).encode(), hashlib.sha256
                    ).hexdigest()
                    reply = json.dumps(dict(target=target, signature=signature))
                else:
                    events.extend(
                        e.get("audio")
                        for e in data["events"]
                        if e["type"] == "diagnostic"
                    )
                    reply = json.dumps(queue)
                    queue.clear()
                writer.write(
                    b"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nConnection: close\r\n\r\n"
                    + reply.encode()
                )
                await writer.drain()
            finally:
                writer.close()

        server = await asyncio.start_server(relay, "127.0.0.1", 0)
        port = server.sockets[0].getsockname()[1]
        for src in Path("fewzen/extension").iterdir():
            if src.suffix == ".js" or src.name == "manifest.json":
                (extension / src.name).write_text(
                    src.read_text().replace("47831", str(port))
                )

        async def camera(name):
            proc = await asyncio.create_subprocess_exec(
                "node",
                "--input-type=module",
                "-e",
                "import {cameraCommand} from './fewzen/avatar/camera.mjs'; console.log(JSON.stringify(await cameraCommand(process.argv[1])))",
                name,
                stdout=asyncio.subprocess.PIPE,
            )
            buf, _ = await proc.communicate()
            queue.append(json.loads(buf))

        await camera("business")
        async with server, async_playwright() as pw:
            ctx = await pw.chromium.launch_persistent_context(
                folder / "profile",
                headless=True,
                executable_path=os.getenv("CHROMIUM", pw.chromium.executable_path),
                ignore_default_args=["--disable-extensions"],
                args=[
                    f"--load-extension={extension}",
                    f"--disable-extensions-except={extension}",
                ],
            )
            # Count any text painted onto the outgoing camera, including during switches.
            await ctx.add_init_script("""{
              window.cameraLabels=0
              const original=CanvasRenderingContext2D.prototype.fillText
              CanvasRenderingContext2D.prototype.fillText=function(...args){
                if(this.canvas.width===960 && this.canvas.height===540)window.cameraLabels++
                return original.apply(this,args)
              }
            }""")
            await ctx.route(
                "https://meet.google.com/**",
                lambda r: r.fulfill(
                    content_type="text/html",
                    body="""<!doctype html>
                    <button autofocus onclick="window.transferred=true">Switch here</button>
                    <button onclick="window.wrong=true">Join now</button>
                    <button hidden onclick="window.wrong=true">Join here too</button>
                    <div id="prompt"></div>
                    <script>
                    const root=document.querySelector('#prompt').attachShadow({mode:'open'})
                    root.innerHTML='<button disabled><span aria-hidden="true">devices</span><span>Join here too</span></button>'
                    const button=root.querySelector('button')
                    window.count=0
                    button.onclick=()=>{
                      window.count++
                      if(document.hidden || count===1)return
                      document.body.innerHTML='<button>Leave call</button>'
                    }
                    setTimeout(()=>button.disabled=false,1400)
                    </script>""",
                ),
            )

            async def wait(condition):
                for _ in range(100):
                    if condition():
                        return
                    await asyncio.sleep(0.1)
                raise AssertionError(str(events[-10:]))

            await wait(lambda: "Camera business" in events)
            page = next(p for p in ctx.pages if "meet.google.com" in p.url)
            await page.wait_for_selector('button:has-text("Leave call")', timeout=11000)
            assert await page.evaluate(
                "count===2 && !window.transferred && !window.wrong"
            )
            worker = ctx.service_workers[0]
            for _ in range(30):
                restored = await worker.evaluate("""async()=>
                  (await chrome.tabs.query({})).some(t=>t.mutedInfo.muted&&!t.active)""")
                if restored:
                    break
                await asyncio.sleep(0.1)
            assert restored
            print(
                "Join here too retried and previous tab restored without transferring"
            )
            await page.evaluate("""async()=>{
              const stream=await navigator.mediaDevices.getUserMedia({video:true})
              const track=stream.getVideoTracks()[0]
              if(track.label!=='Fewzen AI Camera')throw Error('No virtual camera')
              const read=new MediaStreamTrackProcessor({track}).readable.getReader()
              const canvas=document.createElement('canvas')
              canvas.width=960;canvas.height=540
              const ctx=canvas.getContext('2d')
              window.filledSides=()=>[80,880].every(x=>{
                const px=ctx.getImageData(x,40,1,400).data
                const red=px.filter((_,i)=>i%4===0)
                return Math.max(...red)-Math.min(...red)>12
              })
              window.sample=async()=>{
                const {value}=await read.read()
                ctx.drawImage(value,0,0);value.close()
                return canvas.toDataURL('image/jpeg')
              }
            }""")
            samples = set()
            for name in ["business", "studio", "relaxed", "orb"]:
                if name != "business":
                    await camera(name)
                await wait(lambda: "Camera " + name in events)
                await page.evaluate("sample()")
                a = await page.evaluate("sample()")
                if name != "orb":
                    # Sample both wings of the outgoing frame, outside the old square.
                    assert await page.evaluate("filledSides()")
                samples.add(a)
                if name != "orb":
                    queue.append({"event": "nod"})
                await asyncio.sleep(0.75)
                assert a != await page.evaluate("sample()")
                if name != "orb":
                    assert await page.evaluate("window.cameraLabels===0")
                else:
                    assert await page.evaluate("window.cameraLabels>0")
                print(name, "moving camera passed")
            assert len(samples) == 4
            await ctx.close()


if __name__ == "__main__":
    asyncio.run(run())
