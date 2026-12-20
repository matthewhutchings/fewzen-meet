import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { resolveSubmission } from './routing.mjs'
import { start } from './server.mjs'

const input = { mode: 'image', prompt: 'Matthew in a bookshop.' }

test('Matthew images use a local worker and fixed aspect ratios without speech', () => {
  for (const aspectRatio of ['4:5', '1:1', '9:16', '16:9']) {
    const job = resolveSubmission({ ...input, aspectRatio, seed: 0 })
    assert.equal(job.worker, 'local')
    assert.equal(job.image.subject, 'matthew')
    assert.equal(job.image.seed, 0)
    assert.equal(job.speech, undefined)
    const [w, h] = aspectRatio.split(':').map(Number)
    assert.equal(job.image.width * h, job.image.height * w)
  }
  for (const changes of [
    { worker: 'cloud' }, { worker: 'runpod' }, { videoWorker: 'runpod' }, { voice: 'matthew' },
    { subject: 'someone' }, { image: 'file:///private.jpg' }, { prompt: ' ' }, { prompt: 'a'.repeat(1201) },
    { seed: -1 }, { seed: 0.4 }, { seed: 2 ** 32 }, { aspectRatio: 'constructor' },
    { text: 'Read aloud' }, { recordingFrom: 'gen_old' }, { output: { mode: 'video' } },
  ]) assert.throws(() => resolveSubmission({ ...input, ...changes }), { status: 422 })
})

test('image API returns one stable job and seed on repeated submission and never starts cloud work', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'fewzen-image-'))
  const svc = await start(home, 0)
  t.after(async () => {
    svc.close()
    await rm(home, { recursive: true, force: true })
  })
  async function post(path, body) {
    return fetch(svc.url + '/v1/' + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'photo-1' },
      body: JSON.stringify(body),
    })
  }
  await post('queue/pause', {})
  const caps = await (await fetch(svc.url + '/v1/capabilities')).json()
  assert.ok(caps.mode.includes('image'))
  assert.equal(caps.image.worker, 'local')
  assert.equal((await post('generations', { ...input, worker: 'runpod' })).status, 422)
  const response = await post('generations', input)
  assert.equal(response.status, 202)
  const job = await response.json()
  assert.equal(job.mode, 'image')
  assert.equal(job.image.aspectRatio, '4:5')
  assert.equal(job.voiceWorker, undefined)
  assert.equal(job.speech, undefined)
  assert.equal(job.canReuseRecording, false)
  assert.equal(job.canRun, true)
  assert.deepEqual(await (await post('generations', input)).json(), job)
  assert.equal((await post('generations', { ...input, seed: 4 })).status, 409)
  assert.equal((await post('generations/' + job.id + '/cancel', {})).status, 200)
})
