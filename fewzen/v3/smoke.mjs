// No microphone or API usage. Check a second local peer's decoded video.
import assert from 'node:assert/strict'
import { chromium } from '../three/node_modules/playwright-core/index.mjs'
import { start } from '../three/server.mjs'
import { routes } from './live.mjs'
const server = await start(
  0,
  null,
  routes(async () => null),
)
let browser
try {
  browser = await chromium.launch({
    channel: 'chrome',
    args: ['--enable-gpu', '--use-angle=metal', '--mute-audio'],
  })
  const page = await browser.newPage()
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.goto('http://127.0.0.1:' + server.address().port + '/live')
  await page.waitForFunction(() => !document.getElementById('demo').disabled)
  assert.ok(await page.locator('#start').isDisabled())
  await page.evaluate(async () => {
    const setup = performance.now()
    const a = new RTCPeerConnection(),
      b = new RTCPeerConnection()
    const video = document.createElement('video')
    let firstFrameMs
    video.requestVideoFrameCallback(() => {
      firstFrameMs = performance.now() - setup
    })
    video.muted = true
    video.autoplay = true
    video.playsInline = true
    document.body.append(video)
    a.onicecandidate = (e) => e.candidate && b.addIceCandidate(e.candidate)
    b.onicecandidate = (e) => e.candidate && a.addIceCandidate(e.candidate)
    b.ontrack = (e) => {
      video.srcObject = e.streams[0]
    }
    const stream = document.querySelector('canvas').captureStream(30)
    const sender = a.addTrack(stream.getVideoTracks()[0], stream)
    const params = sender.getParameters()
    params.encodings[0].maxBitrate = 8000000
    params.degradationPreference = 'maintain-resolution'
    await sender.setParameters(params)
    await a.setLocalDescription()
    await b.setRemoteDescription(a.localDescription)
    await b.setLocalDescription()
    await a.setRemoteDescription(b.localDescription)
    window.readStats = async () => {
      const s = [...(await b.getStats()).values()].find((x) => x.type === 'inbound-rtp' && x.kind === 'video')
      return {
        t: performance.now(),
        frames: s?.framesDecoded,
        width: video.videoWidth,
        height: video.videoHeight,
        firstFrameMs,
        freezes: s?.freezeCount,
        drops: s?.framesDropped,
      }
    }
  })
  await page.waitForFunction(() => document.querySelector('video').videoWidth === 1920)
  await page.uncheck('#retain')
  await page.click('#demo')
  await page.waitForFunction(() => document.querySelector('#status').textContent.includes('Receiving speech'))
  const before = await page.evaluate(() => window.readStats())
  await page.waitForFunction(() => document.querySelector('#state').textContent === 'Local test complete')
  const after = await page.evaluate(() => window.readStats())
  const result = await page.locator('#status').innerText()
  const fps = ((after.frames - before.frames) * 1000) / (after.t - before.t)
  console.log({ result, before, after, decodedFps: fps })
  assert.deepEqual(errors, [])
  assert.match(result, /peak jaw 0\.[1-9]/)
  assert.ok(after.firstFrameMs > 0)
  assert.equal(after.width, 1920)
  assert.equal(after.height, 1080)
  assert.ok(fps > 0)
} finally {
  await browser?.close()
  server.close()
}
