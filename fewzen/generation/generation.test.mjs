import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import { start } from './server.mjs'
import { resolveJob } from './options.mjs'
import { deliver, validateHook } from './events.mjs'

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
    Authorization: 'Bearer ' + (await readFile(join(home, 'api.key'), 'utf8')),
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
  assert.equal((await fetch(svc.url + '/v1/queue')).status, 401)
  await api('health', undefined, 403, { Origin: 'https://other.invalid' })
  const session = await fetch(svc.url + '/session', {
    method: 'POST',
    headers: { Origin: svc.url, 'X-Fewzen': 'dashboard', 'Sec-Fetch-Site': 'same-origin' },
  })
  assert.equal(session.status, 200)
  const cookie = session.headers.get('set-cookie').split(';')[0]
  assert.equal((await fetch(svc.url + '/v1/queue', { headers: { cookie } })).status, 200)
  await api('queue/pause', {})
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
  assert.equal((await fetch(svc.url + job.files.script)).status, 401)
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
