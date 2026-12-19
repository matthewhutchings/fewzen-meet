import { cameraPath } from './camera.mjs'
import { planPerformance, inflections, perform } from './performance.mjs'
import { liveSpeech } from './live.mjs'
import * as T from 'three'
import { portrait } from './portrait.mjs'
import { loadVisemes, detector, speechMotion, neuralMotion } from './visemes.mjs'
import { timeline, analyse, articulation, pose as phoneme } from './speech.mjs'
const $ = (id) => document.getElementById(id)
const renderer = new T.WebGLRenderer({
  canvas: $('view'),
  antialias: true,
  alpha: true,
  powerPreference: 'high-performance',
})
renderer.setSize(1280, 720, false)
const scene = new T.Scene(),
  camera = new T.OrthographicCamera(-3.83, 3.83, 2.155, -2.155, 0.01, 50)
camera.position.set(0, -0.31, 8.96)
camera.lookAt(0, -0.31, 0)
scene.background = new T.Color('#798d88')
const room = await new T.TextureLoader().loadAsync('/room.png')
room.colorSpace = T.SRGBColorSpace
const blur = document.createElement('canvas')
blur.width = 960
blur.height = 540
const ctx = blur.getContext('2d')
ctx.filter = 'blur(10px)'
ctx.drawImage(room.image, -32, -18, 1024, 576)
const bg = new T.CanvasTexture(blur)
bg.colorSpace = T.SRGBColorSpace
scene.background = bg
scene.add(new T.HemisphereLight(0xfffafa, 0xfff6ef, 2.94))
function light(x, y, z, c, p) {
  const l = new T.DirectionalLight(c, p)
  l.position.set(x, y, z)
  scene.add(l)
  return l
}
const keyLight = light(-4, 5, 4, 0xfff6ec, 0.32)
Object.assign(keyLight.shadow.camera, {
  left: -1.75,
  right: 1.75,
  top: 2.25,
  bottom: -1.25,
  near: 2,
  far: 12,
})
keyLight.shadow.camera.updateProjectionMatrix()
keyLight.shadow.mapSize.set(2048, 2048)
keyLight.shadow.normalBias = 0.0014
keyLight.shadow.bias = -0.00012
keyLight.castShadow = true
light(3, 1, 2, 0xeaf2ff, 0.21)
light(2, 3, -4, 0xffedd5, 0.36)
const person = await portrait()
scene.add(person.root)
const offline = location.search === '?offline'
const live = liveSpeech()
const audio = new Audio(),
  video = $('film'),
  takes = offline ? [] : await (await fetch('/takes')).json()
let take,
  at,
  solo = false,
  action = '',
  bench = null,
  last = 0,
  samples = [],
  lastText = '',
  report = null
function mode(only) {
  solo = only || !take.video
  $('frames').classList.toggle('single', solo)
  $('reference').hidden = solo
  $('compare').disabled = !take.video
  $('compare').setAttribute('aria-pressed', !solo)
  $('alone').setAttribute('aria-pressed', solo)
  if (solo) video.pause()
  else {
    video.currentTime = audio.currentTime
    if (!audio.paused) video.play()
  }
}
function stop() {
  live.stop()
  audio.pause()
  video.pause()
  $('play').textContent = '▶ Play'
}
function seek(t) {
  audio.currentTime = t
  if (take.video) video.currentTime = t
}
async function load() {
  stop()
  take = takes[$('take').selectedIndex]
  const base = '/takes/' + take.id + '/'
  const [lines, bytes] = await Promise.all([
    fetch(base + 'timing.json').then((r) => r.json()),
    fetch(base + 'narration.wav').then((r) => r.arrayBuffer()),
  ])
  const decoded = await new OfflineAudioContext(1, 1, 24000).decodeAudioData(bytes)
  const samples = decoded.getChannelData(0)
  const features = analyse(samples, decoded.sampleRate)
  $('neural').disabled = !take.neural
  $('speechMode').value = 'timed'
  const neural = take.neural ? await fetch(base + 'unitalker.json').then((r) => r.json()) : null
  let head
  $('speechMode').onchange = async () => {
    if ($('speechMode').value !== 'head' || head) return
    const model = await loadVisemes()
    head = detector(model)
    head.push(samples)
  }
  const pose = timeline(lines, features)
  const plan = planPerformance(lines, decoded.duration, take.performance)
  const accents = inflections(samples, features, 0)
  at = (t) => {
    const s = perform(pose(t + 2 / 30), t, plan, accents)
    if ($('speechMode').value === 'neural' && neural) return neuralMotion(s, neural, t)
    if ($('speechMode').value === 'head' && head) {
      const m = speechMotion(features, t, head.events)
      return { ...s, ...m, hinge: m.shape[0] }
    }
    return s
  }
  if (take.video) video.src = base + 'presenter.mp4'
  audio.src = base + 'narration.wav'
  mode(!take.video)
  await new Promise((ok, no) => {
    audio.onloadedmetadata = ok
    audio.onerror = no
  })
  $('seek').max = audio.duration
}
async function play() {
  live.stop()
  if (audio.ended) seek(0)
  action = ''
  if (!solo) {
    video.currentTime = audio.currentTime
    await video.play()
  }
  await audio.play()
  $('play').textContent = 'Ⅱ Pause'
}
function stats(arr) {
  const ordered = arr.slice().sort((a, b) => a - b)
  return {
    frames: arr.length,
    fps: +((1000 * arr.length) / arr.reduce((s, x) => s + x, 0)).toFixed(1),
    p95: +ordered[Math.floor(arr.length * 0.95)].toFixed(2),
    over33: arr.filter((x) => x > 1000 / 30).length,
  }
}
function display(r) {
  $('fps').textContent = r.fps + ' fps'
  $('p95').textContent = r.p95 + ' ms'
  $('slow').textContent = r.over33 + ' / ' + r.frames
}
async function benchmark() {
  stop()
  seek(0)
  report = null
  bench = null
  $('note').textContent = 'Measuring one complete playback at ' + resolution() + '…'
  await play()
  bench = { intervals: [], prev: 0, drift: [], solo }
}
audio.onended = () => {
  stop()
  if (!bench) return
  if (bench.intervals.length) {
    report = {
      ...stats(bench.intervals),
      solo: bench.solo,
      resolution: resolution(),
      duration: audio.duration,
      triangles: renderer.info.render.triangles,
      calls: renderer.info.render.calls,
      maxVideoClockDifferenceMs: bench.drift.length ? Math.round(Math.max(...bench.drift) * 1000) : null,
    }
    display(report)
    $('note').textContent =
      'Complete · ' +
      report.triangles.toLocaleString() +
      ' triangles · ' +
      report.calls +
      ' draw calls · ' +
      (solo ? '3D only' : '3D and film') +
      ' · Frame intervals include browser scheduling.'
  }
  bench = null
}
function orbit(deg, elevation = 0) {
  const a = (deg * Math.PI) / 180,
    b = (elevation * Math.PI) / 180
  camera.position.set(
    -8.96 * Math.sin(a) * Math.cos(b),
    -0.31 + 8.96 * Math.sin(b),
    8.96 * Math.cos(a) * Math.cos(b),
  )
  camera.lookAt(0, -0.31, 0)
}
let blinkStart = -Infinity
let transition
$('blink').onclick = () => {
  blinkStart = performance.now()
}
function frame(now) {
  const t = audio.currentTime,
    s = live.pose(now) ?? at(t)
  if (action) {
    delete s.motion
    s.smile = action === 'smile' ? 0.64 : 0
    s.cheek = s.smile
    s.think = +(action === 'think')
    s.look = 0
    s.brows = null
    s.nod = 0
    s.shape = [0, 0, 0, 0, 0, 0]
    s.hinge = 0
    s.tongue = null
    if (transition) {
      const u = Math.min(1, Math.max(0, (now - transition.start) / 360))
      const w = u * u * (3 - 2 * u)
      for (const k of ['smile', 'think', 'cheek']) s[k] = transition.from[k] * (1 - w) + s[k] * w
      if (u === 1) transition = null
    }
  }
  const held = $('hold').value
  if (held && !live.playing) {
    const shape = phoneme(held)
    Object.assign(s, {
      phone: held,
      shape,
      hinge: shape[0],
      tongue: articulation(shape, +(held === 'θ'), 0, +(held === 's')),
    })
  }
  lastPose = { smile: s.smile, think: s.think, cheek: s.cheek ?? s.smile }
  orbit(+$('orbit').value)
  // The preview control affects only the lids. Preserve the playback clock
  // for the recording, including during pauses and frame-by-frame seeking.
  if (now - blinkStart < 345) {
    s.blinkTime = 1.8 + (now - blinkStart) / 1000
    if (s.motion) s.motion.lids = null
  } else if (!live.playing && !action && t > 0 && !audio.ended) s.blinkTime = t
  person.update(
    s,
    !action && !live.playing && t > 0 && !audio.ended ? t : now / 1000,
    (+$('turn').value * Math.PI) / 180,
  )
  const close = $('mouthZoom').getAttribute('aria-pressed') === 'true'
  if (close) camera.setViewOffset(1920, 1080, 616, 424, 688, 387)
  renderer.render(scene, camera)
  if (close) camera.clearViewOffset()
  if (!solo && !audio.paused) {
    const diff = Math.abs(video.currentTime - t)
    if (bench) bench.drift.push(diff)
    if (diff > 0.085 && video.readyState >= 2 && !video.seeking) video.currentTime = t
  }
  if (bench) {
    if (bench.prev) bench.intervals.push(now - bench.prev)
    bench.prev = now
  }
  if (last) samples.push(now - last)
  last = now
  if (samples.length >= 35) {
    if (!report) display(stats(samples))
    samples = []
  }
  $('seek').value = t
  $('clock').textContent = t.toFixed(1) + ' / ' + audio.duration.toFixed(1) + ' s'
  $('phone').textContent = s.phone.trim() || '—'
  const text = action
    ? { idle: 'Listening', think: 'Thinking', smile: 'Smiling' }[action]
    : s.line || 'Ready to listen'
  if (text !== lastText) {
    $('caption').textContent = text
    lastText = text
  }
  requestAnimationFrame(frame)
}
function clear() {
  live.stop()
  bench = null
  report = null
  action = ''
  $('note').textContent = 'Live · ' + resolution() + ' · Recorded motion follows phonemes and audio.'
}
$('orbit').oninput = () => {
  $('azimuth').textContent = $('orbit').value + '°'
}
$('turn').oninput = () => {
  $('angle').textContent = $('turn').value + '°'
}
$('seek').oninput = () => {
  clear()
  seek(+$('seek').value)
}
$('reset').onclick = () => {
  clear()
  stop()
  seek(0)
  $('turn').value = 0
  $('turn').oninput()
  $('orbit').value = 0
  $('orbit').oninput()
}
$('mouthZoom').onclick = () => {
  mode(true)
  $('mouthZoom').setAttribute('aria-pressed', $('mouthZoom').getAttribute('aria-pressed') !== 'true')
}
$('speed').onchange = () => {
  audio.playbackRate = video.playbackRate = +$('speed').value
}
$('hold').onchange = () => {
  if ($('hold').value) {
    stop()
    mode(true)
  }
}
$('play').onclick = () => {
  $('hold').value = ''
  clear()
  if (audio.paused) play()
  else stop()
}
$('test').onclick = benchmark
$('compare').onclick = () => {
  clear()
  mode(false)
}
$('alone').onclick = () => {
  clear()
  mode(true)
}
let lastPose = { smile: 0, think: 0, cheek: 0 }
for (const id of ['idle', 'think', 'smile'])
  $(id).onclick = () => {
    clear()
    stop()
    transition = { start: performance.now(), from: lastPose }
    action = id
  }
function resolution() {
  return renderer.domElement.width + ' × ' + renderer.domElement.height
}
function quality(high) {
  renderer.setSize(high ? 2560 : 1280, high ? 1440 : 720, false)
  $('hq').setAttribute('aria-pressed', String(high))
  $('note').textContent = '3D view · ' + resolution()
}
$('hq').onclick = () => quality($('hq').getAttribute('aria-pressed') !== 'true')
function hairQuality(high) {
  const count = person.hairQuality(high)
  renderer.shadowMap.enabled = high
  $('hairQuality').value = high ? 'cinematic' : 'live'
  $('note').textContent = count.toLocaleString('en-GB') + ' modelled hairs · ' + resolution()
  return count
}
$('hairQuality').onchange = () => hairQuality($('hairQuality').value === 'cinematic')
function inspection(on, muscles = false, hairOnly = false) {
  person.inspect(on, muscles, hairOnly)
  $('inspectHair').setAttribute('aria-pressed', String(hairOnly))
  $('muscles').setAttribute('aria-pressed', String(muscles))
  $('modelLabel').textContent = hairOnly
    ? 'Hair geometry  ·  Portrait textures off'
    : muscles
      ? 'Muscle activity  ·  Amber shows contraction'
      : '02  Matthew in 3D'
  const lights = scene.children.filter((c) => c.isLight)
  lights.forEach((l, i) => (l.intensity = (on ? [0.71, 3.25, 0.54, 1.9] : [2.94, 0.32, 0.21, 0.36])[i]))
  scene.background = on ? new T.Color('#273932') : bg
  $('clay').setAttribute('aria-pressed', on && !muscles && !hairOnly)
}
$('clay').onclick = () => inspection($('clay').getAttribute('aria-pressed') !== 'true')
$('muscles').onclick = () => {
  const on = $('muscles').getAttribute('aria-pressed') !== 'true'
  inspection(on, on)
}
$('inspectHair').onclick = () => {
  const on = $('inspectHair').getAttribute('aria-pressed') !== 'true'
  inspection(on, false, on)
}
async function exportModel() {
  const { GLTFExporter } = await import('./exporters/GLTFExporter.js')
  const copy = await portrait()
  copy.hairQuality($('hairQuality').value === 'cinematic')
  const clip = copy.clip(at, audio.duration)
  const file = await new GLTFExporter().parseAsync(copy.root, { binary: true, animations: [clip] })
  return new Blob([file], { type: 'model/gltf-binary' })
}
$('save').onclick = async () => {
  const a = document.createElement('a')
  a.download = $('hairQuality').value === 'cinematic' ? 'Matthew-cinematic.glb' : 'Matthew-3D.glb'
  a.href = URL.createObjectURL(await exportModel())
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 5000)
}
for (const t of takes) $('take').add(new Option(t.title))
$('take').onchange = () => {
  clear()
  load()
}
if (offline) renderer.render(scene, camera)
else {
  if (!takes.length) throw Error('No Matthew recordings. Create an audio job first.')
  if (location.hash === '#mouth') {
    const ix = takes.findIndex((t) => t.id === 'mouth-study')
    if (ix >= 0) $('take').selectedIndex = ix
    renderer.setSize(1920, 1080, false)
    $('mouthZoom').setAttribute('aria-pressed', true)
  }
  await load()
  requestAnimationFrame(frame)
}
async function speak(text) {
  $('hold').value = ''
  clear()
  stop()
  mode(true)
  seek(0)
  await live.speak(text)
}
$('say').onsubmit = (e) => {
  e.preventDefault()
  if (live.playing) {
    stop()
    $('note').textContent = 'Speech stopped.'
  } else speak($('words').value)
}
const lens = new T.PerspectiveCamera((2 * Math.atan(2.155 / 15) * 180) / Math.PI, 16 / 9, 0.1, 60)
function shot(t, edited, cinematic, followCamera, transparent) {
  const previous = scene.background
  try {
    if (transparent) scene.background = null
    if (!cinematic) return capture(t, 0, 0, 0, 'canvas', edited ? 'talk' : false)
    const { azimuth, elevation, zoom, pan, turn, gazeX, gazeY } = cameraPath(t, followCamera)
    const a = (azimuth * Math.PI) / 180,
      b = (elevation * Math.PI) / 180
    const radius = 15 / zoom + 0.5
    const targetY = -0.31 + 1.66 * (1 - 1 / zoom) + 0.045
    lens.position.set(
      radius * Math.sin(a) * Math.cos(b),
      targetY + radius * Math.sin(b),
      radius * Math.cos(a) * Math.cos(b),
    )
    lens.lookAt(pan, targetY, 0)
    if (!transparent) {
      bg.repeat.set(0.8 / zoom, 0.8 / zoom)
      bg.offset.set((1 - bg.repeat.x) / 2 - azimuth * 0.005, (1 - bg.repeat.y) / 2 - elevation * 0.009)
    }
    const s = at(t)
    // Off-centre presenters see the lens at a different angle.
    const dx = lens.position.x - (s.pose?.x ?? 0) * 0.0766
    const correction =
      followCamera && s.pose?.x ? (Math.atan2(dx, lens.position.z) * 180) / Math.PI - azimuth : 0
    const rise = followCamera ? ((s.pose?.y ?? 0) * 0.0431) / radius : 0
    s.tracking = { gazeX: gazeX + 0.16 * correction * 0.104, gazeY: gazeY + rise * 5.73 }
    person.update(s, t, ((turn + 0.84 * correction) * Math.PI) / 180, true)
    renderer.render(scene, lens)
    return $('view')
  } finally {
    scene.background = previous
    bg.repeat.set(1, 1)
    bg.offset.set(0, 0)
  }
}
function capture(t, angle = 0, azimuth = 0, tilt = 0, lossless = false, eyes = false) {
  orbit(azimuth, tilt)
  person.update(at(t), t, (angle * Math.PI) / 180, true)
  if (eyes === 'talk') {
    const zoom = 1.015 + 0.022 * Math.sin(t * 0.091) + 0.009 * Math.cos(t * 0.17)
    camera.setViewOffset(1920, 1080, 960 - 960 / zoom, 540 - 540 / zoom, 1920 / zoom, 1080 / zoom)
  } else if (eyes === 'intro') {
    const zoom = 0.935 + 0.035 * Math.sin(t * 0.24)
    camera.setViewOffset(2560, 1440, 1280 - 1830 / zoom, 720 - 758 / zoom, 2560 / zoom, 1440 / zoom)
  } else if (eyes === 'face') camera.setViewOffset(2560, 1440, 512, 182, 1536, 864)
  else if (eyes) camera.setViewOffset(2560, 1440, 960, 371, 640, 360)
  renderer.render(scene, camera)
  if (eyes) camera.clearViewOffset()
  if (lossless === 'canvas') return $('view')
  return $('view')
    .toDataURL(lossless ? 'image/png' : 'image/jpeg', 0.95)
    .split(',')[1]
}
window.lab = {
  shot,
  segment(lines, pcm, offset, width, height, cinematic, plan) {
    if (!offline) throw Error('Offline renderer required')
    if (renderer.domElement.width !== width) renderer.setSize(width, height, false)
    if (renderer.shadowMap.enabled !== cinematic) hairQuality(cinematic)
    const samples = new Float32Array(Uint8Array.fromBase64(pcm).buffer)
    const features = analyse(samples, 24000)
    const pose = timeline(lines, features)
    const accents = inflections(samples, features, offset)
    // Anticipate the sound by two frames. SyncNet comparisons on short
    // and long Matthew takes showed a consistent lag across the timeline.
    at = (t) => perform(pose(t - offset + 2 / 30), t, plan, accents)
  },
  hairQuality,
  quality,
  inspection,
  capture,
  speak,
  live,
  mode,
  benchmark,
  seek,
  exportModel,
  get report() {
    return report
  },
  get ready() {
    return renderer.info.render.calls > 0
  },
}
