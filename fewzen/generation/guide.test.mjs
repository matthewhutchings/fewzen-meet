import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { start } from './server.mjs'
import { resolveSubmission } from './routing.mjs'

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
