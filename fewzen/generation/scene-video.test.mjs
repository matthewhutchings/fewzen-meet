import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { resolveSubmission } from './routing.mjs'
import { scenePlan, verifyScene } from './scene-video.mjs'
import { start } from './server.mjs'
import { queue } from './queue.mjs'

const shot = { mode: 'video', prompt: 'One sailboat crossing a lake.' }

test('local image and video jobs resolve only saved images or uploaded photos', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'fewzen-references-'))
  const q = queue(home)
  q.pause(true)
  t.after(async () => {
    q.close()
    await rm(home, { recursive: true, force: true })
  })
  const [prior] = q.submit([{ mode: 'image', prompt: 'A café.' }])
  const submit = (referenceImage, options = {}) =>
    q.submit([{ ...shot, referenceImage, ...options }])[0].job
  const asset = 'media_' + 'b'.repeat(24)
  for (const id of [prior.id, asset, 'https://example.com/a.png', '/tmp/a.jpg', '../../data', null])
    assert.throws(() => submit(id), { status: 422 })
  prior.status = 'completed'
  prior.result = { files: { image: 'portrait.png' } }
  assert.throws(() => submit(prior.id), /unavailable/)
  await mkdir(q.dir(prior.id), { recursive: true })
  await writeFile(join(q.dir(prior.id), 'portrait.png'), 'fixture')
  await mkdir(join(home, 'assets'))
  const metadata = (kind) => writeFile(join(home, 'assets', asset + '.json'),
    JSON.stringify({ kind, file: asset + '.jpg', width: 1200, height: 800 }))
  await writeFile(join(home, 'assets', asset + '.jpg'), 'fixture')
  await metadata('video')
  assert.throws(() => submit(asset), /Upload/)
  await metadata('image')
  for (const mode of ['image', 'video']) {
    const reused = submit(prior.id, { mode })
    const uploaded = submit(asset, { mode })
    assert.equal(reused.referenceFile, join('jobs', prior.id, 'portrait.png'))
    assert.equal(uploaded.referenceFile, join('assets', asset + '.jpg'))
    assert.equal(uploaded.worker, 'local')
    assert.equal((reused.sceneVideo || reused.image).referenceImage, prior.id)
    assert.throws(() => submit(asset, { mode, worker: 'runpod' }), { status: 422 })
  }
  assert.throws(() => submit(asset, { subject: 'matthew' }), /saved portraits/)
  prior.result.files = { still: 'portrait.png' }
  assert.equal(submit(prior.id).sceneVideo.referenceImage, prior.id)
})

test('silent shots and spoken presenter jobs remain distinct', () => {
  const job = resolveSubmission(shot)
  assert.equal(job.worker, 'local')
  assert.equal(job.speech, undefined)
  assert.equal(job.sceneVideo.subject, 'scene')
  assert.equal(job.sceneVideo.seconds, 3)
  assert.equal(job.stillSize, undefined)
  assert.deepEqual(scenePlan(job.sceneVideo), { width: 768, height: 448, frames: 49, count: 48 })
  const portrait = resolveSubmission({ ...shot, subject: 'matthew', aspectRatio: '9:16', seconds: 5, seed: 0 })
  assert.deepEqual(portrait.stillSize, [720, 1280])
  assert.equal(portrait.sceneVideo.seed, 0)
  assert.deepEqual(scenePlan(portrait.sceneVideo), { width: 448, height: 768, frames: 81, count: 80 })
  const presenter = resolveSubmission({ mode: 'video', text: 'Hello.' })
  assert.equal(presenter.speech.generator, 'ming-tuned')
  assert.equal(presenter.worker, 'runpod')
  assert.equal(presenter.sceneVideo, undefined)
  for (const changes of [
    { worker: 'runpod' }, { worker: 'cloud' }, { voiceWorker: 'local' }, { voice: 'matthew' },
    { text: 'Hello.' }, { lines: [] }, { recordingFrom: 'gen_old' }, { seconds: 30 }, { seconds: 2.5 },
    { subject: '../other' }, { aspectRatio: '4:5' }, { prompt: '' }, { prompt: '<lora:example:1>' },
    { seed: 2 ** 32 }, { seed: -2 }, { mode: 'audio' }, { mode: 'script' },
  ]) assert.throws(() => resolveSubmission({ ...shot, ...changes }), { status: 422 })
})

test('scene job is idempotent and survives queue transitions without cloud or voice', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'fewzen-scenes-'))
  const svc = await start(home, 0)
  t.after(async () => {
    svc.close()
    await rm(home, { recursive: true, force: true })
  })
  const post = async (path, data, key = 'scene-test') => {
    const r = await fetch(svc.url + '/v1/' + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key },
      body: JSON.stringify(data),
    })
    assert.ok(r.ok)
    return r.json()
  }
  await post('queue/pause', {})
  const j = await post('generations', shot)
  assert.equal(j.worker, 'local')
  assert.equal(j.engine, 'fastwan-2.2-5b')
  assert.equal(j.voiceWorker, undefined)
  assert.equal(j.canReuseRecording, false)
  assert.equal(j.canRun, true)
  assert.deepEqual(await post('generations', shot), j)
  const route = 'generations/' + j.id
  assert.equal((await post(route + '/cancel', {})).status, 'cancelled')
  assert.equal((await post(route + '/retry', {})).status, 'queued')
  const copy = await post(route + '/regenerate', { seed: 17, subject: 'matthew' }, 'scene-2')
  assert.equal(copy.sceneVideo.seed, 17)
  assert.equal(copy.sceneVideo.subject, 'matthew')
})

test('scene output rejects empty, still and truncated movies', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'fewzen-motion-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const spec = { width: 128, height: 96, seconds: 2, fps: 16 }
  const render = (filter) => {
    const movie = join(home, 'test.mp4')
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', filter, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', movie])
    return verifyScene(movie, spec)
  }
  await render('testsrc2=size=128x96:rate=16:duration=2')
  await assert.rejects(render('testsrc2=size=128x96:rate=16:duration=1'), /duration/)
  await assert.rejects(render('color=black:size=128x96:rate=16:duration=2'), /Blank frame/)
  await assert.rejects(render('color=black:size=128x96:rate=16:duration=2,drawbox=w=64:h=96:c=white:t=fill'), /movement/)
})
