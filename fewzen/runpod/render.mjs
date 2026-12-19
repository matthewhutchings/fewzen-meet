import { T } from './graphics.mjs'
import { portrait } from './portrait.mjs'
import { perform, planPerformance } from './performance.mjs'
import { analyse, browAccents, browPose } from './speech.mjs'
import { loadVisemes, detector, speechMotion } from './visemes.mjs'
const canvas = document.querySelector('canvas')
const renderer = new T.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' })
const gl = renderer.getContext()
const gpu = gl.getParameter(gl.getExtension('WEBGL_debug_renderer_info').UNMASKED_RENDERER_WEBGL)
console.log(gpu)
if (!/NVIDIA/i.test(gpu)) throw Error('Hardware WebGL unavailable')
const scene = new T.Scene(),
  camera = new T.OrthographicCamera(-3.83, 3.83, 2.155, -2.155, 0.01, 50)
camera.position.set(0, -0.31, 8.96)
camera.lookAt(0, -0.31, 0)
const [person, model, room] = await Promise.all([
  portrait(),
  loadVisemes(),
  new T.TextureLoader().loadAsync('/room.png'),
])
room.colorSpace = T.SRGBColorSpace
scene.background = room
scene.add(person.root, new T.HemisphereLight(0xfffafa, 0xfff6ef, 2.94))
for (const [x, y, z, color, power] of [
  [-4, 5, 4, 0xfff6ec, 0.32],
  [3, 1, 2, 0xeaf2ff, 0.21],
  [2, 3, -4, 0xffedd5, 0.36],
]) {
  const light = new T.DirectionalLight(color, power)
  light.position.set(x, y, z)
  scene.add(light)
}
renderer.render(scene, camera)
const plan = planPerformance([], 180, { seed: 112 })
let phrase = [],
  phraseText = '',
  turn = 0
let features,
  beats,
  mouth,
  hinge = 0,
  start,
  offset,
  enabled = false,
  index = 0,
  last = 0
function reset() {
  features = []
  beats = []
  mouth = detector(model, 24000)
  start = null
  offset = 0
}
reset()
const socket = new WebSocket('ws://127.0.0.1:8081/frames')
socket.binaryType = 'arraybuffer'
socket.onopen = () => socket.send(gpu)
socket.onmessage = ({ data }) => {
  if (typeof data === 'string') {
    reset()
    phrase = []
    phraseText = data.startsWith('line:') ? data.slice(5) : ''
    enabled = data !== 'stop'
    if (data === 'start') index = 0
    return
  }
  const pcm = Float32Array.from(new Int16Array(data), (v) => v / 32768)
  const hop = Math.round(offset * 100)
  mouth.push(pcm, offset)
  const speech = analyse(pcm, 24000)
  for (let i = 0; i < speech.length; i++) features[hop + i] = speech[i]
  browAccents(features, beats, hop)
  const now = performance.now()
  if (start === null) {
    start = now + 85
    // Layer speech gestures on the continuous idle clock without resetting eyelids.
    const duration = Math.max(1.3, phraseText.trim().split(/\s+/).length / 2.8)
    phrase = planPerformance([{ line: phraseText, reply: 0, end: duration }], duration, {
      seed: ++turn * 127,
    }).events.filter((e) => ['support', 'line', 'shift'].includes(e.kind))
  } else start = Math.max(start, now - offset * 1000)
  offset += pcm.length / 24000
  // Queue audio in the same stream as the video to preserve relative timing.
  const packet = new Uint8Array(1 + data.byteLength)
  packet[0] = 3
  packet.set(new Uint8Array(data), 1)
  socket.send(packet)
}
const encoder = new VideoEncoder({
  output: (chunk) => {
    if (!enabled) return
    const packet = new Uint8Array(1 + chunk.byteLength)
    packet[0] = chunk.type === 'key' ? 1 : 2
    chunk.copyTo(packet.subarray(1))
    socket.send(packet)
  },
  error: (e) => console.error(e.message),
})
encoder.configure({
  codec: 'vp8',
  width: 1920,
  height: 1080,
  bitrate: 5200000,
  framerate: 30,
  latencyMode: 'realtime',
})
function draw() {
  const now = performance.now()
  if (!enabled || encoder.encodeQueueSize > 2 || socket.bufferedAmount > 1e6) return
  const time = (now / 1000) % 180,
    t = start === null ? 0 : (now - start) / 1000
  const { shape, phone, tongue } = speechMotion(features, t, mouth.events)
  const brows = browPose(beats, t)
  hinge += (shape[0] - hinge) * (1 - Math.exp(-Math.min(0.1, (now - last) / 1000) / 0.044))
  last = now
  const gestures = phrase.map((e) => ({ ...e, start: e.start + time - t, end: e.end + time - t }))
  const state = perform(
    { shape, phone, tongue, hinge, brows, smile: 0, look: 0, think: 0, nod: brows.nod },
    time,
    { ...plan, events: plan.events.concat(gestures) },
    beats.map((b) => ({ at: time - t + b.hop / 100, weight: b.strength, rise: 0 })),
  )
  person.update(state, now / 1000)
  renderer.render(scene, camera)
  const frame = new VideoFrame(canvas, { timestamp: Math.round(now * 1000) })
  encoder.encode(frame, { keyFrame: index++ % 90 === 0 })
  frame.close()
}
setInterval(draw, 1000 / 30)

// Offline frames follow the soundtrack clock, even if rendering is slower than playback.
window.prepareMovie = ({ audio, rows }) => {
  const pcm = Float32Array.from(
    new Int16Array(Uint8Array.from(atob(audio), (c) => c.charCodeAt(0)).buffer),
    (v) => v / 32768,
  )
  const track = detector(model, 24000)
  track.push(pcm, 0)
  const analysis = analyse(pcm, 24000),
    accents = browAccents(analysis)
  const script = planPerformance(rows, pcm.length / 24000, { seed: 112 })
  const hits = accents.map((b) => ({ at: b.hop / 100, weight: b.strength, rise: 0 }))
  let jaw = 0
  const capture = (i) => {
    const t = i / 30,
      { shape, phone, tongue } = speechMotion(analysis, t, track.events)
    const brows = browPose(accents, t)
    jaw += (shape[0] - jaw) * (1 - Math.exp(-1 / 30 / 0.044))
    person.update(
      perform(
        { shape, phone, tongue, hinge: jaw, brows, smile: 0, look: 0, think: 0, nod: brows.nod },
        t,
        script,
        hits,
      ),
      t,
    )
    renderer.render(scene, camera)
    return new Promise(resolve=>canvas.toBlob(resolve,'image/jpeg',0.96))
  }
  window.movieFrames=async ({first,end,id})=>{
    // Let Chromium compress multiple images concurrently. Send in exact time order.
    const pending=[]
    for(let i=first;i<end;i++){
      pending.push(capture(i))
      if(pending.length<4 && i+1<end) continue
      do {
        const body=await pending.shift()
        if(!body || !(await fetch('/encode/'+id,{method:'POST',body})).ok)throw Error('Frame transfer failed')
      } while(i+1===end && pending.length)
    }
  }
}
