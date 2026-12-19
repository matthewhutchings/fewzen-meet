const $ = (id) => document.getElementById(id)
async function post(path, data, sequence) {
  const media = sequence !== undefined
  const response = await fetch('/history/' + path, {
    method: 'POST',
    headers: media
      ? { 'Content-Type': 'application/octet-stream', 'X-Sequence': String(sequence) }
      : { 'Content-Type': 'application/json' },
    body: media ? data : JSON.stringify(data),
  })
  if (!response.ok) throw Error('History write failed')
  return response.json()
}
let saving = 0
window.addEventListener('beforeunload', (e) => {
  if (saving) {
    e.preventDefault()
    e.returnValue = ''
  }
})
export async function record(job, model, mcp) {
  const { id } = await post('start', { model, mcp })
  const ctx = job.ctx
  let start = performance.now(),
    events = [],
    chunks = 0,
    queue = Promise.resolve(),
    incomplete = false,
    finished = false
  let recorder,
    stream,
    mix,
    output,
    firstSound = false,
    spokenAt,
    quiet = 0,
    playing = false
  const log = (type, data = {}) => {
    if (!finished) events.push({ ms: Math.round(performance.now() - start), type, ...data })
  }
  function enqueue(path, data, seq) {
    queue = queue
      .then(() => post(id + '/' + path, data, seq))
      .catch(() => {
        incomplete = true
        $('recordState').textContent = 'Saving failed · check disk space'
      })
  }
  function flush() {
    if (events.length) enqueue('events', events.splice(0))
  }
  const timer = setInterval(flush, 1000)
  function attach(mic) {
    mix = ctx.createChannelMerger(2)
    output = ctx.createMediaStreamDestination()
    mix.connect(output)
    if (mic) ctx.createMediaStreamSource(mic).connect(mix, 0, 0)
    stream = $('view').captureStream(30)
    stream.addTrack(output.stream.getAudioTracks()[0])
    recorder = new MediaRecorder(stream, {
      mimeType: 'video/webm;codecs=vp8,opus',
      videoBitsPerSecond: 4500000,
      audioBitsPerSecond: 128000,
    })
    recorder.ondataavailable = (e) => {
      if (e.data.size) enqueue('media', e.data, chunks++)
    }
    recorder.onerror = () => {
      incomplete = true
      $('recordState').textContent = 'Recording interrupted'
    }
    recorder.start(1500)
    log('recording', { offset: Math.round(performance.now() - start) })
    $('recordState').textContent = '● Recording locally'
  }
  function event(e) {
    const type = e.type
    if (
      [
        'session.input_transcript.delta',
        'session.output_transcript.delta',
        'response.output_text.delta',
        'response.output_audio_transcript.delta',
      ].includes(type)
    ) {
      log('caption', {
        speaker: type === 'session.input_transcript.delta' ? 'You' : 'Matthew',
        text: e.delta,
        start: e.start_ms,
        end: e.end_ms,
      })
    } else if (type === 'conversation.item.input_audio_transcription.completed')
      log('caption', { speaker: 'You', text: e.transcript })
    else if (type === 'error') log('error', { code: e.error?.code, message: e.error?.message })
    else if (type === 'response.event') {
      if (e.event?.type === 'response.completed') log('delegation', { usage: e.event.response?.usage })
    } else if (
      /^(session\.(started|created|closed|usage|delegation\..+)|response\.(created|done)|input_audio_buffer\.speech_(started|stopped)|output_audio_buffer\.(started|stopped|cleared))$/.test(
        type,
      )
    ) {
      log(type, { usage: e.usage ?? e.response?.usage, status: e.response?.status })
    }
  }
  function sound(voiced) {
    if (voiced) {
      quiet = 0
      if (!playing) {
        log('playback', { first: !firstSound })
        playing = true
        firstSound = true
      }
    } else if (playing && ++quiet >= 15) {
      playing = false
      log('quiet')
    }
  }
  function finish(outcome, stats) {
    if (finished) return
    clearInterval(timer)
    const durationMs = Math.round(performance.now() - start)
    log('end', { outcome, ...stats })
    finished = true
    flush()
    $('recordState').textContent = 'Saving…'
    async function done() {
      stream?.getTracks().forEach((t) => t.stop())
      await queue
      try {
        await post(id + '/finish', { chunks, durationMs, outcome, incomplete })
        $('recordState').textContent = incomplete ? 'Partial recording' : 'Saved · open history'
        $('history').href = '/history#' + id
      } catch {
        $('recordState').textContent = 'Save failed · check history'
      }
      saving--
    }
    if (recorder?.state === 'recording') {
      recorder.onstop = done
      recorder.stop()
    } else done()
  }
  saving++
  $('recordState').textContent = 'Logging locally'
  log('start', { model, mcp })
  return { log, attach, finish, event, sound, output: (node) => node.connect(mix, 0, 1) }
}
