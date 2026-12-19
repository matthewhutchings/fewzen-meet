import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import { start, subnet } from './server.mjs'
import { resolveJob } from './options.mjs'
import { deliver, validateHook } from './events.mjs'

test('new languages work with presets, briefs, nested voice and regional Portuguese', () => {
  for (const [language, name] of Object.entries({
    de: 'german',
    fr: 'french',
    nl: 'dutch',
    pl: 'polish',
    'pt-BR': 'brazilian-portuguese',
    sv: 'swedish',
  })) {
    assert.equal(resolveJob({ language, brief: 'Explain meeting notes' }).script.language, language)
    assert.equal(resolveJob({ text: 'Test', preset: 'matthew-' + name }).script.language, language)
    assert.equal(
      resolveJob({ lines: [{ line: 'Test' }], language: 'en', voice: { language } }).script.language,
      language,
    )
  }
  for (const language of ['pt', 'pt-br', 'pt_BR'])
    assert.equal(resolveJob({ text: 'Olá', language }).script.language, 'pt-BR')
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
    voice: { name: 'matthew', language: 'it' },
    lines: [{ line: 'Ciao', expression: 'smile', emotion: 'amusement', seed: 0 }],
  })
  assert.equal(custom.script.portrait, 'studio')
  assert.equal(custom.script.engine, 'live')
  assert.equal(custom.script.language, 'it')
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
  for (const change of [
    { pause: 159 },
    { pace: 2 },
    { emotion: 'mad' },
    { seed: -1 },
    { services: ['bad'] },
  ])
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
  assert.deepEqual(languages, ['en', 'es', 'it', 'de', 'fr', 'nl', 'pl', 'pt-BR', 'sv'])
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
  assert.deepEqual(job.script, resolveJob(base).script)
  assert.throws(() => resolveJob({ text: 'Hi', performance: {} }))
  for (const performance of [
    { intensity: -1 },
    { style: 'unknown' },
    { seed: 1.5 },
    { breathing: 'no' },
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
