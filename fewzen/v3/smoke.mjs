// No microphone or API usage. Check a second local peer's decoded video.
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'
import { chromium } from '../three/node_modules/playwright-core/index.mjs'
import { start } from '../three/server.mjs'
import { routes } from './live.mjs'
const server = await start(
  0,
  null,
  routes(
    async () => 'mock',
    async () => {
      throw Error('No external requests')
    },
    async () => 'mock',
    async () => ({ names: [] }),
  ),
)
let browser
try {
  browser = await chromium.launch({
    channel: 'chrome',
    args: [
      '--enable-gpu',
      '--use-angle=metal',
      '--mute-audio',
      '--use-fake-device-for-media-stream',
      '--use-fake-ui-for-media-stream',
    ],
  })
  const page = await browser.newPage()
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.goto('http://127.0.0.1:' + server.address().port + '/live')
  await page.waitForSelector('#approvalLevel:enabled')
  assert.ok(await page.locator('#start').isDisabled())
  assert.equal(await page.locator('#demo, #preview').count(), 0)
  const level = page.locator('#approvalLevel')
  assert.equal(await level.inputValue(), 'review')
  await level.selectOption('pa')
  await page.selectOption('#model', 'realtime')
  await page.waitForSelector('#start:enabled')
  assert.equal(await level.inputValue(), 'pa')
  assert.equal(await page.getAttribute('#stage', 'aria-busy'), 'false')
  await page.waitForFunction(() => getComputedStyle(document.querySelector('#view')).opacity === '1')
  let selected
  page.on('request', (req) => {
    if (req.url().endsWith('/fewzen/connect')) selected = req.postDataJSON().level
  })
  await page.route('**/fixture.wav', (route) =>
    route.fulfill({
      path: fileURLToPath(
        new URL('../../.fewzen-avatar/three-test/queue-review/performance-v2/narration.wav', import.meta.url),
      ),
    }),
  )
  await page.route('**/live/realtime', async (route) => {
    const body = await page.evaluate(async (sdp) => {
      const remote = new RTCPeerConnection()
      window.remote = remote
      const ctx = new AudioContext()
      await ctx.resume()
      const out = ctx.createMediaStreamDestination()
      const tone = ctx.createBufferSource()
      tone.buffer = await ctx.decodeAudioData(await (await fetch('/fixture.wav')).arrayBuffer())
      tone.connect(out)
      remote.addTrack(out.stream.getAudioTracks()[0], out.stream)
      remote.ondatachannel = ({ channel }) => {
        channel.send(JSON.stringify({ type: 'session.created' }))
        tone.start()
      }
      await remote.setRemoteDescription({ type: 'offer', sdp })
      await remote.setLocalDescription()
      return remote.localDescription.sdp
    }, route.request().postData())
    await route.fulfill({ contentType: 'application/sdp', body })
  })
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
  await page.click('#start')
  await page.waitForFunction(() => document.querySelector('#status').textContent.includes('Receiving speech'))
  const before = await page.evaluate(() => window.readStats())
  assert.equal(selected, 'pa')
  assert.ok(await level.isDisabled())
  await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 4000)))
  await page.click('#stop')
  assert.equal(await level.inputValue(), 'review')
  assert.ok(await level.isEnabled())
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
