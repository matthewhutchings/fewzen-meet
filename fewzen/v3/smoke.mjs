// Fake microphone and conversation peer. --runpod uses an existing voice GPU only.
import { liveCloud } from './voice-cloud.mjs'
import assert from 'node:assert/strict'
import { chromium } from '../three/node_modules/playwright-core/index.mjs'
import { start } from '../three/server.mjs'
import { routes } from './live.mjs'
const gpu = process.argv.includes('--runpod')
const cloud = gpu ? liveCloud() : { status: () => ({ status: 'offline' }) }
if (gpu) {
  await cloud.probe()
  assert.equal(cloud.status().status, 'online')
}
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
    cloud,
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
  page.on('pageerror', (e) => { errors.push(e.message); console.error(e.message) })
  page.on('response', r => { if (r.status() >= 400) console.log(r.status(), new URL(r.url()).pathname.split('/').at(-1)) })
  await page.goto('http://127.0.0.1:' + server.address().port + '/live')
  await page.check('#mcp')
  await page.waitForSelector('#approvalLevel:enabled')
  assert.ok(await page.locator('#start').isDisabled())
  assert.equal(await page.locator('#demo, #preview').count(), 0)
  const level = page.locator('#approvalLevel')
  assert.equal(await level.inputValue(), 'review')
  await level.selectOption('pa')
  await page.selectOption('#model', gpu ? 'runpod' : 'local')
  await page.waitForSelector('#start:enabled')
  assert.equal(await level.inputValue(), 'pa')
  assert.equal(await page.getAttribute('#stage', 'aria-busy'), 'false')
  await page.waitForFunction(() => getComputedStyle(document.querySelector('#view')).opacity === '1')
  let selected
  page.on('request', (req) => {
    if (req.url().endsWith('/fewzen/connect')) selected = req.postDataJSON().level
  })
  await page.route('**/live/matthew', async (route) => {
    const body = await page.evaluate(async (sdp) => {
      const remote = new RTCPeerConnection()
      window.remote = remote
      remote.ondatachannel = ({ channel }) => {
        const send = e => channel.send(JSON.stringify(e))
        window.interrupt = () => send({ type: 'input_audio_buffer.speech_started' })
        window.reply = (id, delta) => {
          send({ type: 'response.created', response: { id } })
          send({ type: 'response.output_text.delta', response_id: id, delta })
          send({ type: 'response.done', response: { id, status: 'completed' } })
        }
        send({ type: 'session.created' })
        window.reply('first', 'I was thinking we could try it on Friday.')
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
  await page.waitForTimeout(380)
  await page.evaluate(() => window.interrupt())
  await page.waitForFunction(() => document.querySelector('#status').textContent.includes('Listening'))
  await page.evaluate(() => window.reply('second', 'What did you have in mind?'))
  await page.waitForFunction(() => document.querySelector('#status').textContent.includes('Ming Tuned'))
  assert.equal(await page.locator('#status').innerText(), 'Matthew · Ming Tuned')
  await page.waitForTimeout(2100)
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
  cloud.close?.()
  await browser?.close()
  server.close()
}
