"""Offline Chromium integration check with a fake Meet page and loopback relay."""
import asyncio
import json
import os
import sys
import hashlib
import hmac
from pathlib import Path


from playwright.async_api import async_playwright
from joinly.providers.browser.devices.virtual_display import VirtualDisplay


async def run():
    key=json.loads(Path('/extension/pair.local.json').read_text()).encode()
    mac=lambda s:hmac.new(key,s.encode(),hashlib.sha256).hexdigest()
    target="https://meet.google.com/abc-defg-hij#fewzen=47831-"+"a"*48
    events = []
    queue = []
    async def relay(reader, writer):
        headers = (await reader.readuntil(b"\r\n\r\n")).decode().lower()
        if "origin: chrome-extension://gooldmjkhheedbfhdbfihnlhmombkogl" not in headers:
            print(headers)
        size = int(headers.split("content-length: ")[1].split("\r")[0])
        data = json.loads(await reader.readexactly(size))
        if "nonce" in data:
            assert data['proof']==mac(data['nonce'])
            reply=json.dumps(dict(target=target,signature=mac(data['nonce']+target))).encode()
        else:
            for entry in data["events"]:
                if entry["type"]=="recordError":print("RECORDER ERROR",entry.get("audio"))
            events.extend(data["events"])
            reply = json.dumps(queue).encode()
            queue.clear()
        writer.write(b"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nConnection: close\r\n\r\n"+reply)
        await writer.drain()
        writer.close()

    server = await asyncio.start_server(relay, "127.0.0.1", 47831)
    port = server.sockets[0].getsockname()[1]
    env = os.environ.copy()
    async with server, VirtualDisplay(env=env), async_playwright() as pw:
        context = await pw.chromium.launch_persistent_context(
            "/tmp/test-profile", executable_path=pw.chromium.executable_path,
            headless=False, env=env, ignore_default_args=["--disable-extensions"],
            args=["--load-extension=/extension","--disable-extensions-except=/extension",
                  "--use-fake-device-for-media-stream","--use-fake-ui-for-media-stream","--allow-loopback-in-peer-connection","--disable-features=WebRtcHideLocalIpsWithMdns","--no-sandbox","--disable-gpu","--disable-dev-shm-usage"])
        context.on("page",lambda p: p.on("pageerror",lambda err:print("PAGE ERROR",err)))
        await context.grant_permissions(["microphone","camera"], origin="https://meet.google.com")
        await context.route("https://meet.google.com/**",lambda route: route.fulfill(
            content_type="text/html",body="""<button onclick="window.switched=true">Switch here</button>
            <button onclick="window.wrongJoin=true">Join now</button>
            <button id="also" disabled onclick="window.joins=(window.joins||0)+1;this.innerText='Leave call'">Join here too</button>
            <script>setTimeout(()=>document.querySelector('#also').disabled=false,1300)</script>"""))
        for _ in range(70):
            page=next((p for p in context.pages if "meet.google.com" in p.url), None)
            if page:
                break
            await asyncio.sleep(.5)
        assert page, "No Meet tab"
        worker=context.service_workers[0]
        tabs=await worker.evaluate("async()=> (await chrome.tabs.query({})).map(t=>[t.active,t.mutedInfo.muted])")
        print("active, muted",tabs)
        await page.wait_for_timeout(5200)
        tabs=await worker.evaluate("async()=> (await chrome.tabs.query({})).map(t=>[t.active,t.mutedInfo.muted])")
        assert [True,True] in tabs
        assert await page.evaluate("window.joins===1 && !window.switched && !window.wrongJoin")
        print("PASS: Join here too selected once, no transfer or regular join")
        print("initial recording frames",sum(e["type"]=="record" for e in events))
        assert any(e["type"]=="ready" for e in events)
        await page.evaluate("""()=>{
          const region=document.createElement('div')
          region.setAttribute('aria-label','Captions')
          document.body.append(region)
          let index=0
          const timer=setInterval(()=>{
            region.innerText+=' word'+(++index)
            if(index===24)clearInterval(timer)
          },250)
        }""")
        await page.wait_for_timeout(4500)
        assert any(e["type"]=="caption" and "word1" in e["audio"] for e in events)
        print("PASS: captions delivered during continuous speech")
        await page.evaluate("""async()=>{
          window.stream=await navigator.mediaDevices.getUserMedia({audio:true,video:true})
          const a=new RTCPeerConnection(),b=new RTCPeerConnection()
          window.peers=[a,b]
          for(const track of stream.getTracks())a.addTrack(track,stream)
          const slides=document.createElement('canvas')
          slides.width=1600;slides.height=900
          const brush=slides.getContext('2d')
          const share=slides.captureStream(10)
          window.share=share
          setInterval(()=>{
            brush.fillStyle='#ffce56';brush.fillRect(0,0,1600,900)
            brush.fillStyle='#102443';brush.font='66px sans-serif'
            brush.fillText('Shared screen / Test presentation',150,400)
            brush.fillText('Slide '+Math.floor(performance.now()/3000),150,550)
          },100)
          a.addTrack(share.getVideoTracks()[0],share)
          b.ontrack=e=>{
            if(e.track.kind!=='video')return
            const v=document.createElement('video')
            v.muted=true;v.autoplay=true;v.srcObject=new MediaStream([e.track])
            if(e.streams[0].id===share.id)v.dataset.isPresentation='true'
            document.body.append(v)
          }
          const candidates=[]
          a.onicecandidate=e=>{if(e.candidate)candidates.push(e.candidate)}
          b.onicecandidate=e=>{if(e.candidate)a.addIceCandidate(e.candidate)}
          await a.setLocalDescription(await a.createOffer())
          await b.setRemoteDescription(a.localDescription)
          a.onicecandidate=e=>{if(e.candidate)b.addIceCandidate(e.candidate)}
          for(const c of candidates)await b.addIceCandidate(c)
          await b.setLocalDescription(await b.createAnswer())
          await a.setRemoteDescription(b.localDescription)
        }""")
        assert await page.evaluate("stream.getTracks().length")==2
        proc = await asyncio.create_subprocess_exec(sys.executable,"-u","/room/chrome_audio.py",stdin=-1,stdout=-1,limit=8000000)
        async def get():
            result=json.loads(await asyncio.wait_for(proc.stdout.readline(),40))
            print(result["event"],result.get("text",""))
            return result
        def send(**cmd):
            proc.stdin.write(json.dumps(cmd).encode()+b"\n")
        assert (await get())["event"]=="loaded"
        send(type="ready")
        assert (await get())["event"]=="ready"
        # Chrome now receives 24 kHz Ming samples directly from the Mac.
        # Mount a local Ming test line saying "Tuesday" at /fixture.json.
        fixture=json.loads(Path("/fixture.json").read_text())
        assert fixture["generator"]=="ming-tuned"
        for chunk in fixture["audio"]:
            queue.append(dict(event="audio",audio=chunk))
        queue.append(dict(event="audioEnd"))
        await page.wait_for_timeout(11500)

        print(set(e["audio"] for e in events if e["type"]=="diagnostic"))
        print('WebRTC',await page.evaluate('peers.map(p=>[p.connectionState,p.iceConnectionState,p.localDescription.sdp.includes("candidate:")])'))
        print("Audio stats",await page.evaluate("""async()=>Promise.all(peers.map(async p=>[...(await p.getStats()).values()].filter(s=>s.kind==="audio" && ["media-source","inbound-rtp"].includes(s.type)).map(s=>[s.type,s.totalAudioEnergy,s.totalSamplesReceived])))"""))
        assert any(e['type']=='diagnostic' and '2 incoming video feeds / Presentation' in e['audio'] for e in events)
        assert any(e['type']=='diagnostic' and 'Outgoing video packets detected' in e['audio'] for e in events)
        assert await page.evaluate('stream.getVideoTracks()[0].getSettings().deviceId')=='fewzen-camera'
        print("PASS: orb camera received alongside presentation")
        print('chunks' ,sum(e['type']=='record' for e in events))
        assert any(e["type"]=="played"  for e in events)
        import base64
        import numpy as np
        assert any(np.max(np.frombuffer(base64.b64decode(e["audio"]),dtype="<f4"))>.01 for e in events if e["type"]=="pcm")
        for event in list(events):
            if event["type"]=="pcm":
                send(**event)
        msg=await get()
        assert msg["event"]=="user.message" and "tuesday" in msg["text"].lower()
        queue.append(dict(event="leave"))
        await page.wait_for_event("close",timeout=5000)
        chunks=[e['audio'] for e in events if e['type']=='record']
        assert chunks and [c['seq'] for c in chunks]==list(range(len(chunks)))
        assert any(e['type']=='recordEnd' and e['audio']==len(chunks) for e in events)
        assert any('Microphone sending' in e['audio'] for e in events if e['type']=='diagnostic')
        if Path('/output').is_dir():
            with Path('/output/test.jsonl').open('w') as f:
                for event in events:
                    if event['type'] in ('record','recordEnd'):
                        print(json.dumps(event),file=f)
        send(type="leave")
        assert await proc.wait()==0
        await context.close()
        print("PASS: synthetic camera and microphone, incoming audio, speech, leave")


if __name__ == "__main__":
    asyncio.run(run())
