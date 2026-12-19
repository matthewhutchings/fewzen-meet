import { planPerformance, perform } from './performance.mjs'
import { browAccents, browPose, analyse } from './speech.mjs'
import { loadVisemes, detector, speechMotion } from './visemes.mjs'
export function liveSpeech() {
  let model
  loadVisemes()
    .then((m) => (model = m))
    .catch((e) => console.warn('Using acoustic mouth fallback', e))
  let ctx,
    active = null,
    result = null
  const $ = (id) => document.getElementById(id)
  function stop() {
    const job = active
    if (!job) return
    active = null
    job.cancel.abort()
    for (const node of job.nodes) node.stop()
    $('live').textContent = 'Speak live'
  }
  async function speak(text) {
    stop()
    const start = performance.now()
    ctx ??= new AudioContext({ latencyHint: 'interactive' })
    await ctx.resume()
    const job = {
      start,
      features: [],
      detector: model ? detector(model) : null,
      audioStart: null,
      nodes: [],
      next: 0,
      text,
      plan: planPerformance(
        [{ reply: 0, end: Math.max(2, text.length / 14), line: text }],
        Math.max(10, text.length / 9),
      ),
      cancel: new AbortController(),
      frames: [],
      gaps: 0,
      hinge: 0,
      prev: 0,
    }
    active = job
    result = null
    $('live').textContent = 'Stop'
    $('note').textContent = 'Preparing Matthew’s voice…'
    try {
      const r = await fetch('/speak', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text }),
        signal: job.cancel.signal,
      })
      if (!r.ok)
        throw Error(
          r.status === 409
            ? 'Voice is finishing the last line. Try again shortly.'
            : 'Unable to start speech',
        )
      const reader = r.body.pipeThrough(new TextDecoderStream()).getReader()
      let buffer = ''
      while (active === job) {
        const { done, value } = await reader.read()
        if (done) break
        buffer += value
        const lines = buffer.split('\n')
        buffer = lines.pop()
        for (const line of lines) {
          const event = JSON.parse(line)
          if (event.error) throw Error(event.error)
          if (!event.pcm) continue
          let pcm = new Float32Array(Uint8Array.from(atob(event.pcm), (c) => c.charCodeAt(0)).buffer)
          if (!job.next) {
            const first = pcm.findIndex((x) => Math.abs(x) > 0.012)
            if (first < 0) continue
            pcm = pcm.subarray(Math.max(0, first - 360))
          }
          const audio = ctx.createBuffer(1, pcm.length, 24000)
          audio.copyToChannel(pcm, 0)
          const node = ctx.createBufferSource()
          node.buffer = audio
          node.connect(ctx.destination)
          // Reserve the initial analysis window once. Schedule later blocks
          // contiguously unless the synthesizer actually missed its deadline.
          const earliest = ctx.currentTime + (job.next ? 0.005 : Math.max(0.07, 0.32 - audio.duration))
          if (job.next && job.next < earliest) job.gaps++
          const when = Math.max(job.next, earliest)
          if (!job.next) {
            job.firstMs = Math.round(performance.now() - start + (when - ctx.currentTime) * 1000)
            $('note').textContent =
              'First speech scheduled in ' + job.firstMs + ' ms · Live lips and jaw follow speech cues.'
          }
          // Schedule acoustic cues against the actual sound clock. Offset
          // each chunk independently so gaps never shift subsequent words.
          job.audioStart ??= when
          const offset = Math.round((when - job.audioStart) * 100)
          job.detector?.push(pcm, when - job.audioStart)
          const cues = analyse(pcm, audio.sampleRate)
          for (let i = 0; i < cues.length; i++) job.features[offset + i] = cues[i]
          browAccents(job.features, (job.accents ??= []), offset)
          node.start(when)
          job.next = when + audio.duration
          job.nodes.push(node)
        }
      }
      if (!job.next) throw Error('No speech received')
      job.done = true
    } catch (e) {
      if (active === job) {
        stop()
        $('note').textContent = e.message
      }
    }
  }
  function pose(now) {
    const j = active
    if (!j) return null
    if (j.done && ctx.currentTime >= j.next) {
      result = {
        firstMs: j.firstMs,
        visemes: j.detector?.events.length ?? 0,
        underruns: j.gaps,
        frames: j.frames.length,
        fps: Math.round((1000 * j.frames.length) / j.frames.reduce((a, b) => a + b, 0)),
      }
      stop()
      $('note').textContent =
        'First speech scheduled in ' +
        result.firstMs +
        ' ms · ' +
        result.underruns +
        ' buffer underruns · ' +
        result.fps +
        ' fps during speech'
      return null
    }
    if (j.next) {
      if (j.prev) j.frames.push(now - j.prev)
      j.prev = now
    }
    const time = j.audioStart === null ? -1 : ctx.currentTime - j.audioStart - (ctx.outputLatency || 0)
    const { shape, tongue, phone } = speechMotion(j.features, time, j.detector?.events)
    const brows = browPose(j.accents ?? [], time)
    const dt = Math.min(0.1, (now - (j.lastPose ?? now - 16)) / 1000)
    j.lastPose = now
    j.hinge += (shape[0] - j.hinge) * (1 - Math.exp(-dt / 0.044))
    const s = {
      shape,
      brows,
      tongue,
      hinge: j.hinge,
      line: j.text,
      phone,
      nod: brows.nod,
      think: 0,
      look: 0,
      smile: 0,
    }
    // Live speech has no future PCM. Use only observed voiced attacks.
    return perform(
      s,
      time,
      j.plan,
      (j.accents ?? []).map((b) => ({ at: b.hop / 100, weight: b.strength, rise: 0 })),
    )
  }
  return {
    speak,
    pose,
    stop,
    get result() {
      return result
    },
    get playing() {
      return !!active
    },
  }
}
