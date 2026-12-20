import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import { start, subnet } from './server.mjs'
import { resolveSubmission } from './routing.mjs'
import { resolveJob } from './options.mjs'
import { deliver, validateHook } from './events.mjs'

test('only Ming languages work with presets, briefs and nested voice', () => {
  for (const [language, name] of Object.entries({
    de: 'german',
    fr: 'french',
    es: 'spanish',
  })) {
    assert.equal(resolveJob({ language, brief: 'Explain meeting notes' }).script.language, language)
    assert.equal(resolveJob({ text: 'Test', preset: 'matthew-' + name }).script.language, language)
    assert.equal(
      resolveJob({ lines: [{ line: 'Test' }], language: 'en', voice: { language } }).script.language,
      language,
    )
  }
  for (const language of ['pt', 'pt-br', 'pt_BR', 'it', 'sv', 'nl', 'pl'])
    assert.throws(() => resolveJob({ text: 'Test', language }), /language/)
  assert.throws(() => resolveJob({ language: 'xx', text: 'Test' }), /language/)
})

test('approved defaults, nested controls and script limits', () => {
  const { script } = resolveJob({ text: 'Hi there.\nWelcome.' })
  assert.deepEqual(
    [script.portrait, script.engine, script.mouth, script.voice, script.lines.length],
    ['business', 'detail', 'restrained', 'matthew', 2],
  )
  const custom = resolveJob({
    avatar: { engine: 'live' },
    preset: 'matthew-studio',
    voice: { name: 'matthew', language: 'fr' },
    lines: [{ line: 'Ciao', expression: 'smile', emotion: 'amusement', seed: 0 }],
  })
  assert.equal(custom.script.portrait, 'studio')
  assert.equal(custom.script.engine, 'live')
  assert.equal(custom.script.language, 'fr')
  for (const change of [
    { mouth: 'muse' },
    { voice: 'bella', language: 'es' },
    { engine: 'anything' },
    { text: 'x'.repeat(211) },
    { room: '../image' },
    { output: { fps: 25 } },
    { arbitrary: true },
  ])
    assert.throws(() => resolveJob({ text: 'Hello', ...change }))
  for (const change of [{ pause: 159 }, { pace: 2 }, { emotion: 'mad' }, { seed: -1 }, { services: ['bad'] }])
    assert.throws(() => resolveJob({ lines: [{ line: 'Welcome', ...change }] }))
})
test('signed notifications require an explicitly configured endpoint', async (t) => {
  const webhook = 'https://example.invalid/callback'
  const env = { ...process.env }
  t.after(() => {
    process.env = env
  })
  process.env.FEWZEN_GENERATION_WEBHOOK = webhook
  process.env.FEWZEN_WEBHOOK_SECRET = 'k'.repeat(32)
  assert.throws(() => validateHook('https://example.invalid/other'))
  await deliver({ input: { webhook }, status: 'completed' }, { id: 'demo' }, async (url, init) => {
    assert.equal(url, webhook)
    assert.equal(init.redirect, 'error')
    assert.match(init.headers['X-Fewzen-Signature'], /^sha256=[a-f0-9]{64}$/)
    assert.equal(JSON.parse(init.body).event, 'generation.completed')
    return new Response(null, { status: 204 })
  })
})
test('local API persists jobs, validates batches, retries, serves only published files', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'fewzen-test-'))
  let svc = await start(home, 0)
  t.after(async () => {
    svc.close()
    await rm(home, { recursive: true, force: true })
  })
  const headers = {
    'Content-Type': 'application/json',
  }
  async function api(path, data, status = 200, extra = {}) {
    const r = await fetch(svc.url + '/v1/' + path, {
      method: data ? 'POST' : 'GET',
      headers: { ...headers, ...extra },
      body: JSON.stringify(data),
    })
    const result = await r.json()
    assert.equal(r.status, status, JSON.stringify(result))
    return result
  }
  assert.equal((await fetch(svc.url + '/v1/queue')).status, 200)
  await api('health', undefined, 403, { Origin: 'https://other.invalid' })
  await assert.rejects(readFile(join(home, 'api.key')), { code: 'ENOENT' })
  assert.equal((await api('openapi.json')).components.securitySchemes, undefined)
  assert.deepEqual(await api('voices'), ['matthew'])
  assert.deepEqual((await api('capabilities')).voice, ['matthew'])
  const schema = (await api('openapi.json')).components.schemas.Generation.properties.voice.oneOf
  const languages = (await api('capabilities')).language
  assert.deepEqual(languages, ['en', 'es', 'de', 'fr'])
  assert.deepEqual(schema[1].properties.language.enum, languages)
  assert.deepEqual(schema[0].enum, ['matthew'])
  assert.deepEqual(schema[1].properties.name.enum, ['matthew'])
  await api('queue/pause', {})
  for (const voice of ['george', 'daniel', 'fable', 'lewis', 'bella']) {
    await api('generations', { text: 'Test', mode: 'audio', voice }, 422)
    await api('generations', { text: 'Test', mode: 'video', voice: { name: voice } }, 422)
  }
  const item = { title: 'Demo', text: 'Hello.', mode: 'script' }
  await api('batches', { jobs: [item, { ...item, mouth: 'muse' }] }, 422)
  assert.equal((await api('queue')).jobs.length, 0)
  const batch = {
    jobs: [item, { ...item, priority: 'high' }, { ...item, scheduledAt: '2099-05-01T10:00:00Z' }],
  }
  const key = { 'Idempotency-Key': 'my-batch' }
  const [one, two, later] = (await api('batches', batch, 202, key)).jobs
  assert.equal(two.position, 1)
  assert.equal(later.position, undefined)
  assert.equal((await api('batches', batch, 202, key)).jobs[0].id, one.id)
  await api('generations', item, 409, key)
  const a = 'generations/' + one.id,
    b = 'generations/' + two.id
  assert.equal((await api(a + '/promote', {})).position, 1)
  await api(b + '/pause', {})
  await api(b + '/resume', {})
  await api(b + '/cancel', {})
  await api(a + '/retry', {}, 409)
  svc.close()
  svc = await start(home, 0)
  assert.equal((await api('queue')).paused, true)
  assert.equal((await api(b)).status, 'cancelled')
  await api(b + '/retry', {})
  await api(b + '/cancel', {})
  await api('queue/resume', {})
  let job
  for (let i = 0; i < 60; i++) {
    job = await api(a)
    if (['failed', 'completed'].includes(job.status)) break
    await delay(100)
  }
  assert.equal(job.status, 'completed')
  assert.deepEqual(Object.keys(job.files), ['script', 'transcript', 'bundle'])
  assert.equal((await fetch(svc.url + job.files.script)).status, 200)
  const range = await fetch(svc.url + job.files.bundle, { headers: { ...headers, Range: 'bytes=0-1' } })
  assert.equal(range.status, 206)
  assert.equal(await range.text(), 'PK')
  await api('files/' + one.id + '/job.json', undefined, 404)
  const copy = await api(a + '/regenerate', { text: 'Changed.' }, 202)
  assert.notEqual(copy.id, one.id)
  await api('generations/' + copy.id + '/cancel', {})
  assert.equal((await api(a + '/input')).text, 'Hello.')
  const events = await fetch(svc.url + '/v1/events', { headers })
  assert.equal(events.headers.get('content-type'), 'text/event-stream')
  await events.body.cancel()
})

test('LAN access is limited to the private interface and its local subnet', () => {
  const lan = subnet('192.168.0.244', 24)
  assert.equal(lan.check('192.168.0.35'), true)
  assert.equal(lan.check('192.168.1.35'), false)
  assert.equal(lan.check('203.0.113.5'), false)
  assert.equal(subnet('10.0.1.1', 16).check('10.0.2.2'), false)
  assert.equal(subnet('172.16.1.1', 26).check('172.16.1.128'), false)
  assert.throws(() => subnet('0.0.0.0', 24))
  assert.throws(() => subnet('203.0.113.10', 24))
})

test('3D scripts preserve words and scope extended limits to the long-form renderer', () => {
  const text = 'Can the team prepare a quote today? '.repeat(420).trim()
  const job = resolveJob({ preset: 'matthew-3d', text })
  assert.equal(job.camera, 'edited')
  assert.equal(job.quality, 'standard')
  assert.equal(job.script.engine, '3d')
  assert.equal(job.script.lines.length, 420)
  assert.equal(job.script.lines.map((r) => r.line).join(' '), text)
  assert.throws(() => resolveJob({ text }))
  const long = 'An enquiry '.repeat(120).trim()
  const parts = resolveJob({ avatar: { engine: '3d' }, text: long }).script.lines
  assert.ok(parts.every((r) => r.line.length <= 210))
  assert.equal(parts.map((r) => r.line).join(' '), long)
  const base = { text: 'Hello', engine: '3d' }
  assert.equal(resolveJob({ ...base, output: { quality: '4k', resolution: '2160p' } }).quality, '4k')
  for (const override of [
    { text: 'Hey. '.repeat(2001) },
    { portrait: 'studio' },
    { text: 'x'.repeat(211) },
    { output: { quality: 'fast' } },
    { output: { quality: 'preview', resolution: '1080p' } },
  ])
    assert.throws(() => resolveJob({ ...base, ...override }))
  assert.throws(() => resolveJob({ text: 'Hello', output: { quality: 'preview' } }))
})

test('3D captions retain the measured start and end of each beat', async () => {
  const { captionCues } = await import('./captions.mjs')
  const line = 'Check the worktops before replacing the doors. '.repeat(4).trim()
  const cues = captionCues([{ line, reply: 3595.91, end: 3605.12 }])
  assert.equal(cues[0].reply, 3595.91)
  assert.equal(cues.at(-1).end, 3605.12)
  assert.equal(
    cues
      .map((c) => c.line)
      .join(' ')
      .replaceAll('\n', ' '),
    line,
  )
  cues.forEach((c, i) => {
    assert.ok(c.end > c.reply)
    if (i) assert.equal(c.reply, cues[i - 1].end)
    assert.ok(c.line.split('\n').length <= 2)
  })
})
test('Matthew performance options validate without changing speech or non-3D defaults', () => {
  const base = { text: 'How can we help?', preset: 'matthew-3d' }
  const job = resolveJob({ ...base, performance: { emotion: 'empathy', seed: 0, breathing: false } })
  assert.equal(job.performance.emotion, 'empathy')
  assert.equal(job.performance.seed, 0)
  assert.equal(job.performance.breathing, false)
  assert.equal(job.performance.motionClip, 'none')
  assert.equal(job.performance.hands, false)
  assert.equal(job.performance.posture, 'standing')
  const seated = resolveJob({ ...base, performance: { hands: true, posture: 'seated' } })
  assert.equal(seated.performance.hands, true)
  assert.equal(seated.performance.posture, 'seated')
  assert.deepEqual(job.script, resolveJob(base).script)
  assert.throws(() => resolveJob({ text: 'Hi', performance: {} }))
  for (const performance of [
    { intensity: -1 },
    { style: 'unknown' },
    { seed: 1.5 },
    { breathing: 'no' },
    { hands: 'false' },
    { posture: 'other' },
    { motionClip: '../private' },
    { eyeContact: 2 },
    { expression: 'happy' },
    { emotion: 'unmapped' },
  ])
    assert.throws(() => resolveJob({ ...base, performance }))
})

test('3D cinematic tracking and transparent masters are independent options', () => {
  const base = { preset: 'matthew-3d', text: 'Welcome to Fewzen.' }
  const job = (output) => resolveJob({ ...base, output })
  assert.equal(job({ camera: 'cinematic' }).followCamera, true)
  assert.equal(job({}).background, 'studio')
  assert.equal(
    job({ camera: 'cinematic', followCamera: false, background: 'transparent' }).followCamera,
    false,
  )
  assert.equal(job({ camera: 'both', background: 'transparent' }).review, false)
  assert.throws(() => job({ camera: 'fixed', followCamera: true }))
  assert.throws(() => job({ camera: 'cinematic', followCamera: 'false' }))
  assert.throws(() => job({ background: 'transparent', review: true, camera: 'both' }))
  assert.throws(() => resolveJob({ text: base.text, output: { camera: 'cinematic' } }))
})

test('independent 3D pose controls preserve the script and validate neck rotation', () => {
  const job = (pose) => resolveJob({ preset: 'matthew-3d', text: 'Hello there.', performance: { pose } })
  const pose = { bodyYaw: 25, headYaw: 11, headRoll: 3, headPitch: 2, x: -16, y: -2 }
  assert.deepEqual(job(pose).performance.pose, pose)
  assert.deepEqual(job(pose).script, job({}).script)
  for (const bad of [
    null,
    [],
    { bodyYaw: 31 },
    { bodyYaw: 24, headYaw: -12 },
    { x: 26 },
    { headPitch: '2' },
    { headRoll: NaN },
    { y: 3 },
    { unknown: 1 },
  ])
    assert.throws(() => job(bad))
})

test('speed presets, camera selection and encoder scope', () => {
  for (const [preset, quality] of Object.entries({
    fast: 'preview',
    production: 'standard',
    cinematic: 'cinematic',
  })) {
    const j = resolveJob({ preset: 'matthew-' + preset, text: 'Example.' })
    assert.equal(j.quality, quality)
    assert.equal(j.script.engine, '3d')
    assert.equal(j.camera, 'edited')
    assert.equal(j.review, false)
  }
  const legacy = resolveJob({ text: 'Example.', output: { camera: 'fixed', encoder: 'hardware' } })
  assert.equal(legacy.encoder, 'hardware')
  assert.equal(legacy.review, false)
  assert.throws(() => resolveJob({ text: 'Example.', output: { encoder: 'auto' } }))
  assert.throws(() => resolveJob({ text: 'Example.', engine: '3d', output: { encoder: 'hardware' } }))
})

test('prefetch requires headroom and never competes with the Detail face pass', async () => {
  const { canOverlap } = await import('./load.mjs')
  const low = { freeGB: 9, cpu: 30, gpu: 50 }
  for (const stage of ['Editing', 'Animating 3D', 'Fixed 3D', 'Packing files']) {
    assert.ok(canOverlap(stage, low))
    for (const delta of [{ gpu: null }, { cpu: null }, { cpu: 82 }, { gpu: 82 }, { freeGB: 3 }])
      assert.equal(canOverlap(stage, { ...low, ...delta }), false)
  }
  for (const stage of ['Animating', 'Narrating', 'Starting', 'Waiting for renderer'])
    assert.equal(canOverlap(stage, low), false)
})

test('prefetch holds video until the preceding worker closes and dispatch honours pause', async (t) => {
  const { queue } = await import('./queue.mjs')
  const { EventEmitter } = await import('node:events')
  const { writeFileSync } = await import('node:fs')
  const root = await mkdtemp(join(tmpdir(), 'queue-slots-'))
  const workers = []
  const load = { data: { freeGB: 10, cpu: 25, gpu: 20 }, close() {} }
  const q = queue(root, {
    load,
    startWorker(_, [folder]) {
      writeFileSync(join(folder, 'result.json'), '{"files":{}}')
      writeFileSync(join(folder, 'script.json'), '{"title":"test"}')
      const child = Object.assign(new EventEmitter(), {
        connected: true,
        send() {
          this.released = true
        },
      })
      workers.push(child)
      return child
    },
  })
  t.after(async () => {
    q.close()
    await rm(root, { recursive: true, force: true })
  })
  const waitFor = async (count) => {
    for (let i = 0; i < 40 && workers.length < count; i++) await delay(50)
    assert.equal(workers.length, count)
  }
  const [a, b, c] = q.submit(['One.', 'Two.', 'One.'].map((text) => ({ worker: 'local', text })))
  await waitFor(1)
  workers[0].emit('message', { stage: 'Editing', progress: 84 })
  await waitFor(2)
  workers[1].emit('message', { videoSlot: true })
  assert.equal(b.stage, 'Waiting for renderer')
  assert.ok(!workers[1].released)
  q.pause(true)
  workers[0].emit('close', 0)
  assert.equal(a.status, 'completed')
  assert.ok(workers[1].released)
  workers[1].emit('close', 0)
  assert.equal(q.list().workers, 0)
  assert.equal(c.status, 'queued')
  q.pause(false)
  await waitFor(3)
  const repeated = JSON.parse(await readFile(join(q.dir(c.id), 'job.json')))
  assert.equal(repeated.reuseAudio, a.id)
  assert.equal(repeated.reuseVideo, a.id)
  workers[2].emit('close', 0)
})

test('Take A defaults to warm mastering and respects explicit mixes', () => {
  const input = { text: 'Hello.' }
  const generator = 'ming-tuned'
  assert.equal(resolveJob(input).mastering, 'warm')
  for (const mastering of ['standard', 'studio', 'warm']) {
    assert.equal(resolveJob({ ...input, voice: { generator, mastering } }).mastering, mastering)
  }
  for (const mode of ['audio', 'video']) {
    const job = resolveJob({ ...input, mode, voice: { mastering: 'studio' } })
    assert.equal(job.mastering, 'studio')
    assert.equal(job.script.voice, 'matthew')
  }
  assert.throws(() => resolveJob({ ...input, voice: { mastering: 'unknown' } }))
})

test('English delivery options validate independently of rendering and language', () => {
  const job = (voice, extra = {}) => resolveJob({ text: 'Hello.', voice, ...extra })
  const generator = 'ming-tuned'
  assert.deepEqual(job({}).speech, { generator, delivery: 'conversational', takes: 1, greetingCheck: 1 })
  assert.equal(job({ language: 'es', takes: 3 }).speech.generator, generator)
  for (const old of ['classic', 'omnivoice', 'voxcpm2', 'ming', 'fish', 'chatterbox', 'step'])
    assert.throws(() => job({ generator: old }), /Ming/)
  for (const invalid of [
    { takes: 0 },
    { takes: 4 },
    { takes: '2' },
    { delivery: 'invalid' },
    { generator: 'classic', takes: 3 },
  ])
    assert.throws(() => job({ generator, ...invalid }))
})

test('regenerating a pre-check greeting cannot reuse unchecked audio or video', async (t) => {
  const { queue } = await import('./queue.mjs')
  const root = await mkdtemp(join(tmpdir(), 'greeting-check-'))
  const q = queue(root)
  t.after(async () => {
    q.close()
    await rm(root, { recursive: true, force: true })
  })
  q.pause(true)
  const input = { worker: 'local', text: 'Hi there.', voice: { generator: 'ming-tuned' } }
  const [parent] = q.submit([input])
  parent.status = 'completed'
  parent.result = { files: { timing: 'timing.json' } }
  assert.equal(q.submit([input], undefined, parent)[0].job.reuseAudio, parent.id)
  delete parent.job.speech.greetingCheck
  const [fresh] = q.submit([input], undefined, parent)
  assert.equal(fresh.job.reuseAudio, undefined)
  assert.equal(fresh.job.reuseVideo, undefined)
})

test('cloud jobs validate supported features and keep all spoken text', () => {
  const text = 'Here is one sentence. '.repeat(34).trim()
  const job = resolveSubmission({ worker: 'cloud', engine: 'neural', quality: 'hd', framing: 'close', text })
  assert.equal(job.profile, 'wide')
  assert.equal(job.zoom, 1.24)
  assert.equal(job.worker, 'runpod')
  assert.equal(job.script.lines.map((r) => r.line).join(' '), text)
  assert.ok(job.script.lines.every((r) => r.line.length <= 260))
  assert.throws(() => resolveSubmission({ worker: 'runpod', mode: 'audio', text }))
  assert.throws(() => resolveSubmission({ worker: 'runpod', engine: '3d', text }))
  for (const opt of [
    { worker: 'other' },
    { zoom: 2 },
    { profile: 'studio', framing: 'close' },
    { voiceWorker: 'runpod' },
    { text: 'x'.repeat(261) },
    { lines: [{ line: 'hi' }] },
    { room: 'example' },
    { mode: 'script' },
  ]) {
    assert.throws(() => resolveSubmission({ worker: 'runpod', text, ...opt }), { status: 422 })
  }
})

test('offline cloud jobs remain queued while the Mac runs; management requires an explicit request', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'cloud-queue-'))
  const cloud = {
    current: () => ({ status: 'offline' }),
    ready: () => false,
    touch() {},
    close() {},
    start: (h) => ({ hours: h }),
    stop: () => ({ status: 'stopping' }),
  }
  const svc = await start(home, 0, undefined, cloud)
  t.after(async () => {
    svc.close()
    await rm(home, { recursive: true, force: true })
  })
  const post = async (path, data) =>
    fetch(svc.url + '/v1/' + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    })
  const res = await post('batches', {
    jobs: [
      { worker: 'runpod', text: 'First.', scheduledAt: '2099-01-01T00:00:00Z' },
      { worker: 'local', text: 'Second.', mode: 'script' },
    ],
  })
  assert.equal(res.status, 202)
  const {
    jobs: [a, b],
  } = await res.json()
  const get = async (id) => (await fetch(svc.url + '/v1/generations/' + id)).json()
  for (let i = 0; i < 60 && (await get(b.id)).status !== 'completed'; i++) await delay(100)
  assert.equal((await get(b.id)).status, 'completed')
  assert.equal((await get(a.id)).status, 'queued')
  assert.equal((await get(a.id)).worker, 'runpod')
  assert.equal((await post('generations/' + a.id + '/cancel', {})).status, 200)
  assert.equal((await post('cloud/start', { hours: 0.5 })).status, 202)
  assert.equal((await post('cloud/stop', {})).status, 202)
})

test('API routing defaults to Mac speech and neural video without breaking local or cloud modes', async () => {
  const { resolveSubmission: route } = await import('./routing.mjs')
  const text = 'Welcome.'
  const simple = route({ text })
  assert.deepEqual(
    [simple.worker, simple.voiceWorker, simple.profile, simple.script.engine],
    ['runpod', 'local', 'wide', 'neural'],
  )
  assert.equal(route({ text, mode: 'audio' }).worker, undefined)
  assert.throws(() => route({ text, preset: 'matthew-3d' }), /3D video is disabled/)
  assert.equal(route({ text, worker: 'local' }).script.engine, 'detail')
  assert.equal(route({ text, worker: 'runpod' }).speech.generator, 'ming-tuned')
  assert.throws(() => route({ text, voice: { worker: 'runpod' } }), /Ming/)
  const full = route({
    worker: 'runpod',
    engine: 'neural',
    voice: {
      worker: 'local',
      generator: 'ming-tuned',
      delivery: 'conversational',
      takes: 3,
      mastering: 'studio',
    },
    camera: { style: 'cinematic', movement: 'slow-push', tracking: true, framing: 'medium' },
    background: { type: 'office' },
    output: { resolution: '1080p', fps: 30, captions: true },
    lines: [{ line: text, expression: 'smile', pace: 0.94, pause: 550 }],
  })
  assert.equal(full.camera, 'cinematic')
  assert.equal(full.tracking, true)
  assert.equal(full.script.lines[0].pace, 0.94)
  assert.equal(full.speech.takes, 3)
  assert.equal(full.mastering, 'studio')
  assert.equal(route({ text, language: 'fr' }).script.language, 'fr')
  assert.equal(route({ text, language: 'fr' }).speech.generator, 'ming-tuned')
  assert.throws(() => route({ text, voiceWorker: 'local', worker: 'runpod', profile: 'classic' }))
  assert.throws(() => route({ text, output: { followCamera: true, camera: 'cinematic' } }))
  assert.throws(() => route({ text, worker: 'local', voiceWorker: 'runpod' }))
})

test('recording copies keep the original, never synthesize substitute speech or inherit a webhook', async () => {
  const { recordingCopy, resolveSubmission } = await import('./routing.mjs')
  const source = {
    id: 'gen_saved',
    status: 'completed',
    job: resolveJob({ text: 'Hi.', engine: '3d', output: { camera: 'cinematic', followCamera: true } }),
    result: { files: { audio: 'narration.wav', timing: 'timing.json' } },
    input: { webhook: 'example' },
  }
  const copy = recordingCopy(source)
  assert.equal(copy.webhook, undefined)
  const job = resolveSubmission(copy, () => source)
  assert.equal(job.recordingFrom, source.id)
  assert.equal(job.camera, 'cinematic')
  assert.throws(() => resolveSubmission({ ...copy, text: 'New words.' }, () => source))
  assert.throws(() => resolveSubmission(copy, () => ({ ...source, status: 'failed' })))
})

test('long neural narration uses frame-aligned takes and prefers natural pauses', async () => {
  const { takes } = await import('./remote.mjs')
  assert.deepEqual(takes(30, []), [{ start: 0, end: 750 }])
  const parts = takes(89.21, [{ end: 24 }, { reply: 25 }])
  assert.equal(parts[0].end, 613)
  assert.equal(parts.at(-1).end, 2231)
  assert.ok(parts.every((x, i) => x.end - x.start <= 750 && (!i || parts[i - 1].end === x.start)))
})

test('mixed API batch exposes the default split and explicitly local and cloud overrides', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'route-'))
  const svc = await start(home, 0)
  t.after(async () => {
    svc.close()
    await rm(home, { recursive: true, force: true })
  })
  const post = async (path, data) =>
    fetch(svc.url + '/v1/' + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    })
  await post('queue/pause', {})
  const res = await post('batches', {
    jobs: [
      { text: 'Default.' },
      { text: 'Local.', worker: 'local' },
      { text: 'Cloud.', worker: 'runpod' },
      { mode: 'audio', text: 'Voice.' },
    ],
  })
  assert.equal(res.status, 202)
  const { jobs } = await res.json()
  assert.deepEqual(
    jobs.map((j) => [j.worker, j.voiceWorker, j.engine]),
    [
      ['runpod', 'local', 'neural'],
      ['local', 'local', 'detail'],
      ['runpod', 'local', 'neural'],
      ['local', 'local', 'detail'],
    ],
  )
  assert.equal((await post('generations', { recordingFrom: jobs[0].id })).status, 422)
  assert.equal((await post('generations', { recordingFrom: '../../outside' })).status, 404)
})

test('hybrid dispatch completes each stage once and leaves the GPU free during composition', async (t) => {
  const { queue } = await import('./queue.mjs')
  const { EventEmitter } = await import('node:events')
  const { writeFileSync } = await import('node:fs')
  const home = await mkdtemp(join(tmpdir(), 'split-'))
  const calls = []
  let ready = false
  const q = queue(home, {
    cloud: { current: () => ({ status: 'offline' }), ready: () => ready, touch() {}, close() {} },
    startWorker(_url, [dir]) {
      const child = new EventEmitter()
      calls.push(child)
      writeFileSync(join(dir, 'result.json'), '{"files":{}}')
      writeFileSync(join(dir, 'script.json'), '{"title":"ok"}')
      return child
    },
  })
  t.after(async () => {
    q.close()
    await rm(home, { recursive: true, force: true })
  })
  const [j] = q.submit([{ text: 'Hybrid.' }])
  for (let n = 0; n < 20 && !calls.length; n++) await delay(50)
  assert.equal(q.view(j).phase, 'voice')
  assert.equal(q.cloudRunning(), false)
  calls[0].emit('close', 0)
  assert.equal(j.status, 'queued')
  assert.equal(q.view(j).phase, 'gpu')
  ready = true
  for (let n = 0; n < 20 && calls.length < 2; n++) await delay(50)
  assert.equal(q.cloudRunning(), true)
  ready = false
  calls[1].emit('close', 0)
  assert.equal(q.cloudRunning(), false)
  assert.equal(q.view(j).phase, 'compose')
  calls[2].emit('close', 0)
  assert.equal(j.status, 'completed')
  assert.equal(j.attempts, 1)
})

test('API retires 3D video while retaining previous work and Ming audio', async (t) => {
  const { DatabaseSync } = await import('node:sqlite')
  const home = await mkdtemp(join(tmpdir(), 'video-policy-'))
  const db = new DatabaseSync(join(home, 'queue.db'))
  db.exec('CREATE TABLE jobs(id TEXT PRIMARY KEY, data TEXT NOT NULL)')
  const input = { preset: 'matthew-production', text: 'Example.' }
  const job = resolveJob(input)
  for (const status of ['queued', 'failed', 'completed']) {
    const id = 'gen_' + status
    const row = {
      id,
      input,
      job,
      status,
      result:
        status === 'completed'
          ? { files: { audio: 'narration.wav', timing: 'timing.json', video: 'film.mp4' } }
          : undefined,
    }
    db.prepare('INSERT INTO jobs VALUES (?,?)').run(id, JSON.stringify(row))
  }
  db.close()
  const service = await start(home, 0)
  t.after(async () => {
    service.close()
    await rm(home, { recursive: true, force: true })
  })
  const api = async (path, body, code = 200) => {
    const res = await fetch(service.url + '/v1/' + path, {
      method: body ? 'POST' : 'GET',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
    const value = await res.json()
    assert.equal(res.status, code, JSON.stringify(value))
    return value
  }
  await api('queue/pause', {})
  const caps = await api('capabilities')
  assert.ok(!caps.engine.includes('3d'))
  assert.deepEqual(caps.cloudProfiles, ['wide'])
  assert.ok(!JSON.stringify(await api('openapi.json')).includes('"3d"'))
  assert.deepEqual(await api('presets'), caps.presets)
  assert.equal((await api('generations/gen_queued')).status, 'paused')
  await api('generations/gen_queued/resume', {}, 422)
  await api('generations/gen_failed/retry', {}, 422)
  await api('generations/gen_completed/regenerate', {}, 422)
  assert.ok((await api('generations/gen_completed')).files.video)
  const copy = await api('generations/gen_completed/recording-copy')
  assert.equal((await api('generations', copy, 202)).engine, 'neural')
  for (const opts of [
    { engine: '3d' },
    { avatar: { engine: '3d' } },
    { worker: 'runpod', profile: 'classic' },
    { worker: 'runpod', engine: '3d' },
    ...['fast', 'production', 'cinematic', '3d'].map((name) => ({ preset: 'matthew-' + name })),
  ]) {
    const res = await api('generations', { text: 'Hello.', ...opts }, 422)
    assert.match(res.error, /3D video is disabled/)
  }
  await api('batches', { jobs: [{ text: 'Hello.' }, input] }, 422)
  assert.equal((await api('queue')).jobs.length, 4)
  await api('generations', { worker: 'runpod', mode: 'audio', text: 'Hello.' }, 422)
  assert.equal((await api('generations', { mode: 'audio', text: 'Hello.' }, 202)).speech.generator, 'ming-tuned')
})

test('Take A keeps related questions together for audio and neural video', async () => {
  const { resolveSubmission } = await import('./routing.mjs')
  const voice = { generator: 'ming-tuned' }
  const question =
    'Before we get into the numbers, can I ask you something? If we brought the launch forward a week, what would that mean for your team?'
  const followUp =
    'I’d rather hear about anything that might slow us down now, while we’ve still got time to do something about it.'
  for (const mode of ['audio', 'video']) {
    const job = resolveSubmission({ mode, voice, text: question + ' ' + followUp + '\r\nNext topic.' })
    assert.equal(job.mastering, 'warm')
    assert.equal(job.speech.takes, 1)
    assert.deepEqual(
      job.script.lines.map(({ line, seed, pause, pace }) => [line, seed, pause, pace]),
      [
        [question, 217, 440, 1],
        [followUp, 217, 650, 1],
        ['Next topic.', 217, 650, 1],
      ],
    )
  }
})

test('Tuned Ming keeps explicit pauses and blocks old delivery modes', () => {
  const voice = { generator: 'ming-tuned' }
  const line = { line: 'One. Two.', seed: 0, pace: 0.9, pause: 975, cue: 'question', services: [] }
  assert.deepEqual(resolveJob({ voice, lines: [line] }).script.lines, [line])
  for (const other of [
    { generator: 'classic' },
    { ...voice, delivery: 'presenter' },
    { ...voice, delivery: 'storytelling' },
  ]) {
    assert.throws(() => resolveJob({ voice: other, text: line.line }), /Ming|delivery/)
  }
})

test('Take A prefers sentences, clauses and then words for long passages', () => {
  const voice = { generator: 'ming-tuned' }
  for (const [end, pause] of [
    ['.', 320],
    [',', 220],
    ['', 220],
  ]) {
    const text = 'word '.repeat(24) + 'here' + end + ' ' + 'more '.repeat(30) + 'done.'
    const rows = resolveJob({ voice, text }).script.lines
    assert.equal(rows[0].pause, pause)
    assert.ok(rows.every((row) => row.line.length <= 210))
    assert.equal(rows.map((row) => row.line).join(' '), text)
  }
  assert.throws(() => resolveJob({ voice, text: 'a'.repeat(211) }), /210/)
})

test('archived audio stays downloadable but cannot be replayed by retries, keys or recording copies', async (t) => {
  const { DatabaseSync } = await import('node:sqlite')
  const { queue } = await import('./queue.mjs')
  const { recordingCopy } = await import('./routing.mjs')
  const home = await mkdtemp(join(tmpdir(), 'ming-policy-'))
  const input = { worker: 'local', text: 'Same words.', mode: 'audio' }
  const setup = queue(home)
  setup.pause(true)
  const [source] = setup.submit([input], 'old-key')
  const [waiting] = setup.submit([input])
  await new Promise((done) => setup.close(done))
  const db = new DatabaseSync(join(home, 'queue.db'))
  source.status = 'completed'
  source.result = { files: { timing: 'timing.json', audio: 'narration.wav' } }
  source.job.speech.generator = 'voxcpm2'
  delete waiting.job.speech
  for (const j of [source, waiting])
    db.prepare('UPDATE jobs SET data=? WHERE id=?').run(JSON.stringify(j), j.id)
  db.close()
  const q = queue(home)
  t.after(async () => {
    await new Promise((done) => q.close(done))
    await rm(home, { recursive: true, force: true })
  })
  const old = q.get(source.id)
  assert.equal(q.get(waiting.id).status, 'paused')
  assert.throws(() => q.action(q.get(waiting.id), 'resume'), /Ming/)
  assert.ok(q.view(old).files.audio)
  assert.equal(q.view(old).canReuseRecording, false)
  assert.throws(() => recordingCopy(old), /Ming/)
  assert.throws(() => q.submit([{ recordingFrom: source.id }]), /Ming/)
  assert.throws(() => q.submit([input], 'old-key'), /Ming/)
  const [fresh] = q.submit([input], 'fresh-key', old)
  assert.equal(fresh.job.reuseAudio, undefined)
  assert.equal(fresh.job.speech.generator, 'ming-tuned')
})
