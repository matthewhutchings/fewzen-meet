import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { start } from './server.mjs'
import { resolveSubmission } from './routing.mjs'

test('guide discovery is read-only and the workflow examples are accepted by Studio', async t => {
  const home = await mkdtemp(join(tmpdir(), 'fewzen-guide-'))
  const service = await start(home, 0)
  t.after(async () => {
    service.close()
    await rm(home, { recursive: true, force: true })
  })
  const read = async path => {
    const res = await fetch(service.url + path)
    assert.equal(res.status, 200)
    return res.json()
  }
  const index = await read('/v1/guide')
  const { paths, components } = await read(index.links.openapi)
  assert.deepEqual(components.securitySchemes.bearerAuth, { type: 'http', scheme: 'bearer' })
  const full = await read('/v1/openapi.json')
  for (const path of ['/v1/cloud/start', '/v1/cloud/stop', '/v1/queue/pause', '/v1/queue/resume']) {
    assert.ok(full.paths[path].post)
    assert.equal(paths[path], undefined)
  }
  assert.ok(paths['/v1/generations'].post)
  assert.ok(paths['/v1/generations/{id}/cancel'].post)
  assert.deepEqual(paths['/v1/guide/{topic}'].get.parameters[0].schema.enum, index.topics.map(t => t.id))
  assert.equal(index.readOnly, true)
  const pages = await Promise.all(index.topics.map(t => read(t.path)))
  assert.deepEqual(index.quickstart.request, pages.find(p => p.topic === 'audio').examples[0])
  const manual = await (await fetch(service.url + index.links.manual)).text()
  const { runpod } = pages.find(p => p.topic === 'queue')
  assert.equal(runpod.endpoint, '/v1/cloud/enable')
  assert.ok(manual.includes('POST ' + runpod.endpoint))
  const enable = paths[runpod.endpoint].post
  assert.deepEqual(enable.security, [{ bearerAuth: [] }])
  const schema = enable.requestBody.content['application/json'].schema
  assert.equal(schema.type, 'object')
  assert.deepEqual(schema.required, ['minutes'])
  assert.equal(schema.additionalProperties, false)
  assert.deepEqual(schema.properties.minutes, { type: 'integer', enum: [30] })
  assert.deepEqual(schema.properties.dryRun.enum, [true])
  assert.deepEqual(runpod.accessCheck.body, { minutes: 30, dryRun: true })
  assert.ok(enable.responses[200].content['application/json'].schema.properties.dryRun)
  assert.equal(enable.responses[202].content['application/json'].schema.$ref, '#/components/schemas/GPU')
  assert.deepEqual(runpod.body, { minutes: 30 })
  assert.equal((await fetch(service.url + runpod.endpoint, {
    method: runpod.method, headers: { 'Content-Type': runpod.contentType }, body: JSON.stringify(runpod.body),
  })).status, 503)
  assert.doesNotMatch(JSON.stringify([index, pages, manual]),
    /\/v1\/(?:cloud\/(?:start|stop)|queue\/(?:pause|resume))|\.fewzen-avatar|127\.0\.0\.1|192\.168\.|\.env\b|keepWarm/)
  assert.deepEqual(pages.map(p => p.topic), index.topics.map(t => t.id))
  for (const id of ['__proto__', 'constructor', 'bad', 'image/extra'])
    assert.equal((await fetch(service.url + '/v1/guide/' + id)).status, 404)
  assert.deepEqual((await read('/v1/queue')).jobs, [])
  const post = (path, body) => fetch(service.url + path, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  })
  assert.equal((await post('/v1/queue/pause', {})).status, 200)
  const id = 'media_' + 'a'.repeat(24)
  const file = id + '.png'
  await writeFile(join(home, 'assets', file), 'fixture')
  await writeFile(join(home, 'assets', id + '.json'), JSON.stringify({ file, kind: 'image', width: 800, height: 600 }))
  for (const page of pages) {
    for (const { endpoint, body, poll } of page.examples ?? []) {
      if (body.recordingFrom) {
        const job = resolveSubmission(body, (id) => ({
          id, status: 'completed', result: { files: { audio: 'narration.wav', timing: 'timing.json' } },
          job: { speech: { generator: 'ming-tuned' }, script: { voice: 'matthew', language: 'en', title: 'Fixture' } },
        }))
        assert.equal(job.recordingFrom, body.recordingFrom)
        continue
      }
      const res = await post(endpoint, body.referenceImage ? { ...body, referenceImage: id } : body)
      const job = await res.json()
      assert.equal(res.status, 202, page.topic + ' ' + JSON.stringify(job))
      assert.equal((await read(poll.replace('{id}', job.id))).status, 'queued')
      if (body.worker === 'local') assert.equal(job.worker, 'local')
    }
  }
  assert.equal((await read('/v1/queue')).running, false)
})

test('agent guide examples match queue routing and GPU management stays opt-in', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'fewzen-guide-'))
  const starts = []
  const service = await start(home, 0, undefined, {
    current: () => ({ status: 'offline' }),
    ready: () => false,
    touch() {},
    close() {},
    start(hours, keepWarm) {
      starts.push({ hours, keepWarm })
      return { status: 'starting' }
    },
  })
  t.after(async () => {
    service.close()
    await rm(home, { recursive: true, force: true })
  })
  const guide = await readFile(new URL('./AI-GUIDE.md', import.meta.url), 'utf8')
  for (const path of ['/llms.txt', '/v1/guide.md']) {
    const res = await fetch(service.url + path)
    assert.equal(res.status, 200)
    assert.equal(await res.text(), guide)
  }
  const post = async (path, data) =>
    fetch(service.url + '/v1/' + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    })
  assert.equal((await post('queue/pause', {})).status, 200)
  const bodies = [...guide.matchAll(/```json\n([\s\S]*?)\n```/g)].map((m) => JSON.parse(m[1]))
  assert.equal(bodies.length, 7)
  const routes = []
  for (const body of bodies) {
    if (body.recordingFrom) {
      const job = resolveSubmission(body, (id) => ({
        id,
        status: 'completed',
        result: { files: { audio: 'narration.wav', timing: 'timing.json' } },
        job: { speech: { generator: 'ming-tuned' }, script: { voice: 'matthew', language: 'en', title: 'Fixture' } },
      }))
      assert.equal(job.camera, 'cinematic')
      assert.equal(job.recordingFrom, body.recordingFrom)
      continue
    }
    if (body.timeline) {
      const response = await post('productions', body)
      assert.equal(response.status, 202, await response.clone().text())
      continue
    }
    const res = await post(body.jobs ? 'batches' : 'generations', body)
    const obj = await res.json()
    assert.equal(res.status, 202, JSON.stringify(obj))
    for (const j of obj.jobs ?? [obj]) routes.push([j.mode, j.worker, j.voiceWorker, j.engine])
  }
  assert.deepEqual(routes, [
    ['video', 'runpod', 'local', 'neural'],
    ['audio', 'local', 'local', 'detail'],
    ['video', 'local', 'local', 'detail'],
    ['video', 'runpod', 'local', 'neural'],
    ['script', 'local', 'local', 'detail'],
    ['script', 'local', 'local', 'detail'],
  ])
  assert.equal(starts.length, 0)
  assert.equal((await post('cloud/start', { hours: 1, keepWarm: 'true' })).status, 422)
  assert.equal((await post('cloud/start', { hours: 1, keepWarm: true })).status, 202)
  assert.deepEqual(starts, [{ hours: 1, keepWarm: true }])
})
