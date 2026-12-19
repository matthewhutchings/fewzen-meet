import test from 'node:test'
import assert from 'node:assert/strict'
import { catalogue, shots, shotPlan, jpeg } from './scenes.mjs'
import { recordingCopy, resolveSubmission } from './routing.mjs'

test('all ten scene profiles have bounded face crops and private assets', async () => {
  assert.equal(shots.length, 10)
  assert.equal(new Set(shots.map((s) => s.key)).size, 10)
  for (const [
    i,
    {
      file,
      crop: [x, y, n],
    },
  ] of shots.entries()) {
    const item = catalogue()[i]
    assert.ok(!JSON.stringify(item).includes(file))
    assert.ok(x >= 0 && y >= 0 && x + n <= 1672 && y + n <= 941)
    if (item.available) {
      const jpg = await jpeg(shots[i])
      assert.equal(jpg.readUInt16BE(0), 0xffd8)
      assert.ok(jpg.toString('base64').length < 700000)
    }
  }
})

test('automatic edits prefer line breaks and cover every audio frame exactly once', () => {
  const pcm = Buffer.alloc(1811 * 1280)
  assert.deepEqual(shotPlan(124, [], pcm.subarray.bind(pcm)), [{ start: 0, end: 124 }])
  const plan = shotPlan(1811, [{ end: 8 }, { reply: 9 }], pcm.subarray.bind(pcm))
  assert.equal(plan[0].end, 213)
  assert.equal(plan.at(-1).end, 1811)
  for (const [i, { start, end }] of plan.entries()) {
    assert.equal(start, plan[i - 1]?.end ?? 0)
    assert.ok(end - start >= 50 && end - start <= 300)
  }
  pcm.fill(31)
  pcm.fill(0, 115 * 1280, 119 * 1280)
  assert.ok([117, 118].includes(shotPlan(220, [], pcm.subarray.bind(pcm))[0].end))
})

test('reject scene controls without a compatible shot or renderer', () => {
  for (const body of [
    { scene: '../../file' },
    { angle: 'host' },
    { scene: 'podcast', worker: 'local' },
    { scene: 'casual', voiceWorker: 'runpod' },
    { scene: 'podcast', angle: 'chair' },
    { scene: 'studio', camera: { mode: 'multi' } },
    { scene: 'podcast', output: { background: 'transparent' } },
    { scene: 'podcast', camera: { mode: 'multi', angles: ['host', 'host'] } },
    { scene: 'podcast', camera: { tracking: true } },
  ]) {
    assert.throws(() => resolveSubmission({ text: 'Welcome.', ...body }))
  }
})

test(
  'scene copies only reuse the same performance',
  {
    skip: !catalogue()
      .slice(0, 2)
      .every((s) => s.available),
  },
  () => {
    const job = resolveSubmission({
      text: 'Welcome.',
      scene: 'podcast',
      camera: { mode: 'multi', movement: 'cinematic' },
    })
    assert.deepEqual([job.voiceWorker, job.worker, job.zoom, job.camera], ['local', 'runpod', 1, 'cinematic'])
    assert.deepEqual(job.angles, ['host', 'direct'])
    const source = {
      id: 'gen_saved',
      job,
      status: 'completed',
      result: { files: { audio: 'a', timing: 't' } },
    }
    const copy = JSON.parse(JSON.stringify(recordingCopy(source)))
    assert.ok(!resolveSubmission(copy, () => source).newPerformance)
    assert.equal(
      resolveSubmission({ ...copy, camera: { style: 'fixed' }, angle: 'direct' }, () => source)
        .newPerformance,
      true,
    )
    assert.equal(resolveSubmission({ recordingFrom: source.id }, () => source).newPerformance, true)
  },
)

test('scene discovery and queued requests agree with the dashboard', async (t) => {
  const { start } = await import('./server.mjs')
  const { mkdtemp, rm } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const home = await mkdtemp(join(tmpdir(), 'fewzen-scenes-'))
  const server = await start(home, 0)
  t.after(async () => {
    server.close()
    await rm(home, { recursive: true, force: true })
  })
  const post = (path, body) =>
    fetch(server.url + '/v1/' + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
  assert.equal((await post('queue/pause', {})).status, 200)
  const scenes = await (await fetch(server.url + '/v1/scenes')).json()
  assert.deepEqual(scenes, catalogue())
  assert.equal((await fetch(server.url + '/v1/scenes/unknown.jpg')).status, 404)
  const items = scenes.filter((s) => s.available)
  if (!items.length) return
  const preview = await fetch(server.url + items[0].preview)
  assert.equal(preview.headers.get('content-type'), 'image/jpeg')
  assert.ok((await preview.arrayBuffer()).byteLength > 1000)
  for (const { scene, angle } of items) {
    const res = await post('generations', { text: 'Welcome.', scene, angle })
    const body = await res.json()
    assert.equal(res.status, 202)
    assert.equal(body.scene, scene)
    assert.deepEqual(body.angles, [angle])
    assert.equal(body.voiceWorker, 'local')
    assert.equal(body.worker, 'runpod')
  }
})

test(
  'multi sends each speech sample once with the selected portrait and resumes downloaded takes',
  {
    skip: !catalogue()
      .slice(0, 2)
      .every((s) => s.available),
  },
  async (t) => {
    const { remote } = await import('./remote.mjs')
    const { mkdtemp, readFile, writeFile, rm } = await import('node:fs/promises')
    const { tmpdir } = await import('node:os')
    const { join } = await import('node:path')
    const home = await mkdtemp(join(tmpdir(), 'fewzen-angles-'))
    t.after(() => rm(home, { recursive: true, force: true }))
    const path = (name) => join(home, name)
    const save = (name, data) => writeFile(path(name), data)
    const speech = Buffer.alloc(160 * 1280, 30)
    speech.fill(0, 84 * 1280, 89 * 1280)
    await save('timing.json', '[]')
    const opts = {
      path,
      save,
      run: async (bin, args) => {
        if (args.at(-1).endsWith('.pcm')) await save('part-speech.pcm', speech)
      },
      update() {},
    }
    const requests = []
    const api = async (route, method, body) => {
      if (method === 'POST') {
        requests.push(body)
        return Response.json({
          id: body.requestId,
          status: 'Ready',
          seconds: Buffer.from(body.pcm16, 'base64').length / 32000,
          render: 1,
          voice: 0,
        })
      }
      if (method === 'DELETE') return Response.json({})
      if (route) return new Response('sample')
      return Response.json({ scenePortrait: true })
    }
    const job = resolveSubmission({ scene: 'podcast', camera: { mode: 'multi' }, text: 'Hello.' })
    await remote(job, opts, { id: 'worker' }, api)
    await remote(job, opts, { id: 'worker' }, api)
    const plan = JSON.parse(await readFile(path('shots.json'), 'utf8'))
    assert.deepEqual(
      plan.map((row) => row.angle),
      ['host', 'direct'],
    )
    assert.equal(requests.length, 2)
    assert.notEqual(requests[0].portrait, requests[1].portrait)
    assert.deepEqual(Buffer.concat(requests.map((req) => Buffer.from(req.pcm16, 'base64'))), speech)
    assert.equal(plan[0].end, plan[1].start)
    assert.equal(plan[1].end, 160)
  },
)

test('wider performances keep the head inside the render and invalidate incompatible recording copies', () => {
  for (const s of shots.filter((s) => s.bodyCrop)) {
    const [x, y, n] = s.bodyCrop
    assert.ok(x >= 0 && y >= 0 && x + n <= 1672 && y + n <= 941)
    const [ox, oy, on] = s.originalCrop
    assert.ok(ox >= x && oy >= y && ox + on <= x + n && oy + on <= y + n)
    if (!catalogue().find((item) => item.key === s.key).available) continue
    const input = { text: 'Test.', scene: s.scene, angle: s.angle }
    assert.equal(resolveSubmission(input).coverage, s.scene === 'interview' ? 'face' : 'upper-body')
    const job = resolveSubmission({ ...input, coverage: 'upper-body' })
    assert.equal(job.coverage, 'upper-body')
    const source = {
      id: 'gen_saved',
      job,
      status: 'completed',
      result: { files: { audio: 'a', timing: 't' } },
    }
    const req = recordingCopy(source)
    assert.equal(req.coverage, 'upper-body')
    assert.ok(!resolveSubmission(req, () => source).newPerformance)
    assert.ok(resolveSubmission({ ...req, coverage: 'face' }, () => source).newPerformance)
  }
  assert.throws(() => resolveSubmission({ text: 'Test.', scene: 'podcast', coverage: 'upper-body' }))
  assert.throws(() => resolveSubmission({ text: 'Test.', coverage: 'face' }))
})

test('interview warmup stays inside the 30 second GPU limit on long narrations', async () => {
  const { takes } = await import('./remote.mjs')
  for (const n of [1, 700, 701, 750, 751, 2000, 125000]) {
    const plan = takes(n / 25, [], 50)
    assert.equal(plan.at(-1).end, n)
    for (const [i, { start, end }] of plan.entries()) {
      assert.equal(start, plan[i - 1]?.end ?? 0)
      assert.ok(end - start + 50 <= 750)
    }
  }
})
