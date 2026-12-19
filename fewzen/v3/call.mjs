import { record } from './record.mjs'
import { connectTools } from './actions.mjs'
import { perform, planPerformance } from './performance.mjs'
import { analyse, browAccents, browPose } from './speech.mjs'
import { detector, loadVisemes, speechMotion } from './visemes.mjs'

const $ = (id) => document.getElementById(id)
const config = await fetch('/live/status').then((r) => r.json())
let model,
  render,
  ready = false
const delay = 0.12
let active = null,
  hinge = 0,
  last = 0,
  tick = 0,
  frames = 0
const plan = planPerformance([], 180, { seed: 112 })
function draw(now) {
  const job = active
  const t = job?.start == null ? 0 : job.ctx.currentTime - job.start - delay - (job.ctx.outputLatency || 0)
  const { shape, phone, tongue } = speechMotion(job?.features || [], t, job?.mouth.events)
  const beats = job?.beats || []
  const brows = browPose(beats, t)
  hinge += (shape[0] - hinge) * (1 - Math.exp(-Math.min(0.1, (now - last) / 1000) / 0.044))
  last = now
  const time = (now / 1000) % 180
  const state = perform(
    { shape, phone, tongue, hinge, brows, smile: 0, look: 0, think: 0, nod: brows.nod },
    time,
    plan,
    beats.map((b) => ({ at: time - t + b.hop / 100, weight: b.strength, rise: 0 })),
  )
  if (!render({ state, time: now / 1000 })) {
    requestAnimationFrame(draw)
    return
  }
  if (job && job.first != null) {
    job.count++
    job.maxJaw = Math.max(job.maxJaw, shape[0])
    if (!job.frameStart) job.frameStart = now
    job.frameEnd = now
  }
  frames++
  if (now - tick >= 1000) {
    job?.journal?.log('performance', { fps: Math.round((1000 * frames) / (now - tick)), jaw: job.maxJaw })
    $('fps').textContent = '1920 × 1080 · ' + Math.round((1000 * frames) / (now - tick)) + ' fps'
    frames = 0
    tick = now
  }
  requestAnimationFrame(draw)
}
$('mcp').checked = config.fewzen
$('activity').textContent = config.fewzen
  ? 'Requested data goes to OpenAI'
  : 'Add FEWZEN_MCP_KEY to .env and refresh'
const level = $('approvalLevel')
const approvalHelp = {
  review: 'Reads run immediately. Review each change before it runs.',
  pa: 'Matthew can save activity notes, create or replace tasks and start or stop timers without a click. Other changes require approval. Applies to this call only.',
  automatic:
    'All available actions run without a click, including sending emails, deleting records and changing access. Anyone Matthew hears could trigger them. Applies to this call only.',
}
function showApprovals() {
  const enabled = $('mcp').checked
  level.disabled = !!active || !enabled
  $('approvalHelp').textContent = enabled
    ? (active ? 'Locked for this session. ' : 'Choose before starting. ') + approvalHelp[level.value]
    : 'Connect Fewzen MCP to enable session approvals.'
  $('approvalHelp').style.color = level.value === 'automatic' ? '#ffb899' : ''
}
level.value = 'review'
level.onchange = showApprovals
$('mcp').onchange = () => {
  level.value = 'review'
  showApprovals()
}
showApprovals()
function ui(state, note = '') {
  showApprovals()
  $('retain').disabled = !!active
  $('mcp').disabled = !!active || !config.fewzen
  $('state').textContent = state
  $('status').textContent = note
  $('start').disabled = !ready || !!active || !config.enabled
  $('model').disabled = !!active
  $('stop').hidden = !active
  $('mute').hidden = !active?.mic
}
function progress(text) {
  $('phase').textContent = text
}

function reveal() {
  if (ready) return
  ready = true
  $('stage').classList.add('online')
  $('stage').setAttribute('aria-busy', 'false')
  ui(
    'Ready',
    config.enabled ? 'Choose your voice and session settings.' : 'Set OPENAI_API_KEY in .env and reload.',
  )
}

function failed(error) {
  console.error(error)
  ready = false
  $('stage').classList.remove('online')
  $('stage').classList.add('failed')
  $('stage').setAttribute('aria-busy', 'false')
  $('retry').hidden = false
  progress('Could not load the 3D model')
  if (active) finish(active, 'Model unavailable')
  else ui('Model unavailable')
}

async function prepareStage() {
  const canvas = $('view')
  if (!canvas.transferControlToOffscreen || !window.Worker) {
    const { build } = await import('./stage.mjs')
    const paint = await build(canvas, progress)
    return (data) => {
      paint(data)
      if (!ready) requestAnimationFrame(reveal)
      return true
    }
  }
  return new Promise((resolve, reject) => {
    const worker = new Worker('/stage.mjs', { type: 'module' })
    let pending = false,
      running = false
    const fail = (error) => {
      worker.terminate()
      if (running) failed(error)
      else reject(error)
    }
    worker.onerror = fail
    worker.onmessage = ({ data }) => {
      if (data.listening) {
        const offscreen = canvas.transferControlToOffscreen()
        worker.postMessage({ canvas: offscreen }, [offscreen])
      }
      if (data.error) return fail(Error(data.error))
      if (data.progress) progress(data.progress)
      if (data.ready) {
        running = true
        resolve((frame) => {
          // Never enqueue stale facial poses while the GPU is busy.
          if (pending) return false
          pending = true
          worker.postMessage(frame)
          return true
        })
      }
      if (data.frame) {
        pending = false
        if (!ready) requestAnimationFrame(reveal)
      }
    }
  })
}

$('retry').onclick = () => location.reload()
ui('Loading Matthew…', 'You can choose your voice and approval level now.')
Promise.all([prepareStage(), loadVisemes()])
  .then(([paint, visemes]) => {
    render = paint
    model = visemes
    tick = performance.now()
    requestAnimationFrame(draw)
  })
  .catch(failed)

function receive(job, track) {
  const ctx = job.ctx
  const stream = new MediaStream([track])
  // Chrome needs an attached media element to pull decoded remote WebRTC audio.
  const pull = new Audio()
  pull.muted = true
  pull.srcObject = stream
  pull.play().catch(() => {})
  const source = ctx.createMediaStreamSource(stream)
  attach(job, source, { stream, pull })
}
function attach(job, source, remote = {}) {
  const ctx = job.ctx
  const tap = new AudioWorkletNode(ctx, 'matthew-tap', { outputChannelCount: [1] })
  const wait = ctx.createDelay(1)
  wait.delayTime.value = delay
  source.connect(tap).connect(wait).connect(ctx.destination)
  job.journal?.output(wait)
  job.audio = { ...remote, source, tap, wait }
  tap.onprocessorerror = () => finish(job, 'Audio analysis failed')
  tap.port.onmessage = ({ data: { pcm, at } }) => {
    if (job !== active) return
    job.start ??= at
    const offset = at - job.start
    job.mouth.push(pcm, offset)
    const features = analyse(pcm, ctx.sampleRate)
    const hop = Math.round(offset * 100)
    for (let i = 0; i < features.length; i++) job.features[hop + i] = features[i]
    browAccents(job.features, job.beats, hop)
    job.journal?.sound(features.some((f) => f.level > 0.15))
    if (job.first == null && features.some((f) => f.level > 0.15)) {
      job.first = performance.now()
      $('status').textContent = 'Receiving speech · 120 ms animation buffer'
    }
    // Discard old events and features without shifting the detector's audio clock.
    if (hop > 1200) {
      job.features.splice(0, 600)
      job.start += 6
      job.beats = job.beats.filter((b) => b.hop > 600)
      for (const b of job.beats) b.hop -= 600
      const events = job.mouth.events
      while (events.length && events[0].t < 6) events.shift()
      for (const e of events) e.t -= 6
    }
  }
}
function finish(job, message = 'Ended') {
  if (active !== job) return
  active = null
  if (job.approvalLevel) {
    level.value = 'review'
    showApprovals()
  }
  if (message !== 'Ended') job.journal?.log('error', { message })
  clearTimeout(job.timeout)
  clearTimeout(job.end)
  job.journal?.finish(message, { frames: job.count, peakJaw: job.maxJaw, visemes: job.mouth.events.length })
  job.abort.abort()
  job.mic?.getTracks().forEach((t) => t.stop())
  job.peer.close()
  if (job.audio?.pull) job.audio.pull.srcObject = null
  job.voice?.stop()
  job.ctx.close()
  const fps = Math.round(((job.count - 1) * 1000) / (job.frameEnd - job.frameStart))
  $('mute').textContent = 'Mute mic'
  ui(
    message,
    job.count > 1
      ? fps +
          ' fps during playback · ' +
          job.mouth.events.length +
          ' recent viseme events · peak jaw ' +
          job.maxJaw.toFixed(2)
      : '',
  )
}
function end() {
  const job = active
  if (!job || job.closing) return
  job.closing = true
  if (job.mic) for (const track of job.mic.getTracks()) track.enabled = false
  if (job.live && job.dc?.readyState === 'open') {
    ui('Ending…')
    job.dc.send(JSON.stringify({ type: 'session.close' }))
    job.end = setTimeout(() => finish(job, 'Disconnected · final usage unconfirmed'), 5000)
  } else finish(job)
}
$('stop').onclick = end
window.addEventListener('pagehide', () => {
  end()
  if (active) finish(active)
})
$('mute').onclick = () => {
  const mic = active?.mic?.getAudioTracks()[0]
  if (mic) {
    mic.enabled = !mic.enabled
    active.journal?.log(mic.enabled ? 'unmute' : 'mute')
    $('mute').textContent = mic.enabled ? 'Mute mic' : 'Unmute mic'
  }
}
async function describe(peer) {
  await peer.setLocalDescription()
  if (peer.iceGatheringState !== 'complete')
    await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(Error('Network setup timed out')), 6000)
      peer.onicegatheringstatechange = () => {
        if (peer.iceGatheringState === 'complete') {
          clearTimeout(timeout)
          resolve()
        }
      }
    })
  return peer.localDescription
}
async function connect() {
  if (active) return
  const ctx = new AudioContext({ sampleRate: 48000, latencyHint: 'interactive' })
  const peer = new RTCPeerConnection()
  const job = (active = {
    ctx,
    peer,
    abort: new AbortController(),
    mouth: detector(model, ctx.sampleRate),
    features: [],
    beats: [],
    maxJaw: 0,
    count: 0,
    approvalLevel: $('mcp').checked ? level.value : null,
    local: $('model').value === 'matthew',
    live: $('model').value === 'session',
  })
  ui('Connecting…')
  job.timeout = setTimeout(() => finish(job, 'Connection timed out'), 35000)
  peer.ontrack = (e) => {
    if (active === job && !job.local) receive(job, e.track)
  }
  peer.addEventListener('connectionstatechange', () => {
    job.journal?.log('connection', { state: peer.connectionState })
    if (peer.connectionState === 'failed') finish(job, 'Connection failed')
  })
  try {
    await ctx.resume()
    await ctx.audioWorklet.addModule('/tap.mjs')
    if (active !== job) return
    $('recordState').textContent = 'Recording off'
    if (job.local) warmVoice()
    if ($('retain').checked) {
      job.journal = await record(job, $('model').selectedOptions[0].text, !!job.approvalLevel)
      if (active !== job) {
        job.journal.finish('Cancelled', {})
        return
      }
    }
    if (job.approvalLevel) {
      ui('Discovering Fewzen tools…')
      job.tools = await connectTools(job)
      if (active !== job) return
    }
    const mic = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true },
      video: false,
    })
    if (active !== job) {
      mic.getTracks().forEach((t) => t.stop())
      return
    }
    job.mic = mic
    job.journal?.attach(mic)
    if (job.local) {
      const input = ctx.createGain()
      attach(job, input)
      job.voice = localSpeech(ctx, input, (note) => {
        if (active === job) $('status').textContent = note
      })
    }
    peer.addTrack(mic.getAudioTracks()[0], mic)
    ui('Connecting to OpenAI…')
    const dc = (job.dc = peer.createDataChannel('oai-events'))
    dc.onclose = () => finish(job, 'Disconnected')
    dc.onmessage = ({ data }) => {
      if (active !== job) return
      const e = JSON.parse(data)
      job.journal?.event(e)
      job.tools?.event(e)
      job.voice?.event(e)
      if (e.type === 'session.closed') return finish(job)
      if (e.type === 'error') return finish(job, 'OpenAI session error')
      if (e.type === 'session.started' || e.type === 'session.created') {
        clearTimeout(job.timeout)
        ui('Connected', 'Speak to Matthew. Use End to close the paid session.')
      }
    }
    const offer = await describe(peer)
    const response = await fetch('/live/' + $('model').value, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/sdp',
        ...(job.tools ? { 'X-Fewzen-Session': job.tools.id } : {}),
      },
      body: offer.sdp,
      signal: job.abort.signal,
    })
    const sdp = await response.text()
    if (!response.ok) throw Error(sdp)
    await peer.setRemoteDescription({ type: 'answer', sdp })
  } catch (e) {
    finish(job, e.name === 'NotAllowedError' ? 'Microphone access declined' : e.message)
  }
}
function warmVoice() {
  fetch('/speak/warm', { method: 'POST' }).catch(() => {})
}
$('model').onchange = () => {
  if ($('model').value === 'matthew') warmVoice()
}
$('start').onclick = connect

// Use OpenAI for understanding and text. Only the local worker reads the voice reference.
function localSpeech(ctx, input, note) {
  let id,
    buffer = '',
    next = 0,
    queue = Promise.resolve(),
    controller = new AbortController()
  const nodes = new Set()
  function stop() {
    controller.abort()
    controller = new AbortController()
    id = null
    buffer = ''
    queue = Promise.resolve()
    for (const node of nodes) node.stop()
    nodes.clear()
    next = 0
  }
  async function play(text, signal) {
    if (signal.aborted) return
    const r = await fetch('/speak', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text }),
      signal,
    })
    if (!r.ok) throw Error('Matthew voice unavailable (' + r.status + ')')
    const reader = r.body.pipeThrough(new TextDecoderStream()).getReader()
    let data = '',
      received = false
    while (!signal.aborted) {
      const { done, value } = await reader.read()
      if (done) break
      data += value
      const lines = data.split('\n')
      data = lines.pop()
      for (const line of lines) {
        const e = JSON.parse(line)
        if (e.error) throw Error(e.error)
        if (!e.pcm || signal.aborted) continue
        const pcm = new Float32Array(Uint8Array.fromBase64(e.pcm).buffer)
        const audio = ctx.createBuffer(1, pcm.length, 24000)
        audio.copyToChannel(pcm, 0)
        const node = ctx.createBufferSource()
        node.buffer = audio
        node.connect(input)
        nodes.add(node)
        node.onended = () => {
          nodes.delete(node)
          node.disconnect()
        }
        const at = Math.max(next, ctx.currentTime + (received ? 0.01 : 0.09))
        node.start(at)
        next = at + audio.duration
        if (!received) note('Matthew · speaking locally')
        received = true
      }
    }
    if (!received && !signal.aborted) throw Error('No local audio returned')
  }
  function flush(final) {
    while (buffer.trim()) {
      const boundary = buffer.search(/[.!?](?=\s|$)/)
      let cut = boundary >= 0 ? boundary + 1 : final ? buffer.length : 0
      if (cut > 205 || (!cut && buffer.length > 205))
        cut = buffer.lastIndexOf(' ', 205) > 0 ? buffer.lastIndexOf(' ', 205) : 205
      if (!cut) return
      const text = buffer.slice(0, cut).trim()
      buffer = buffer.slice(cut)
      const signal = controller.signal
      queue = queue
        .then(() => play(text, signal))
        .catch((e) => {
          if (!signal.aborted) note(e.message)
        })
    }
  }
  function event(e) {
    if (e.type === 'input_audio_buffer.speech_started') {
      stop()
      note('Listening…')
    }
    if (e.type === 'response.created') {
      id = e.response.id
      buffer = ''
      note('Preparing Matthew’s reply…')
    }
    if (e.type === 'response.output_text.delta' && e.response_id === id) {
      buffer += e.delta
      flush(false)
    }
    if (e.type === 'response.done' && e.response.id === id) {
      if (e.response.status === 'completed') flush(true)
      else stop()
    }
  }
  return { event, stop }
}
