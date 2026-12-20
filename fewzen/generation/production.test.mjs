import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, readFile, rm, copyFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { EventEmitter } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { compileProduction } from './production.mjs'
import { queue } from './queue.mjs'
import { start } from './server.mjs'

const root = resolve(fileURLToPath(new URL('../../', import.meta.url)))
const ffmpeg = promisify(execFile)
const fixtureAudio = {
  id: 'media_aaaaaaaaaaaaaaaaaaaaaaaa',
  file: 'media_aaaaaaaaaaaaaaaaaaaaaaaa.wav',
  kind: 'audio',
  duration: 8,
}
const fixtureLogo = {
  id: 'media_bbbbbbbbbbbbbbbbbbbbbbbb',
  file: 'media_bbbbbbbbbbbbbbbbbbbbbbbb.png',
  kind: 'image',
}

function sample(extra = {}) {
  return {
    title: 'Product film',
    timeline: [
      {
        id: 'opening',
        duration: 1,
        visual: { type: 'title', headline: 'Meetings, remembered.', subheadline: 'A Fewzen production' },
      },
      {
        id: 'host',
        visual: { type: 'avatar', avatar: 'matthew', scene: 'podcast', angle: 'host' },
        speech: { text: 'Welcome to Fewzen.' },
      },
    ],
    ...extra,
  }
}

test('timeline compiler maps avatar controls, graphics, overlays and audio to a render plan', () => {
  const input = {
    title: 'Launch',
    audio: { music: { asset: fixtureAudio.id, gain: -24 }, effects: [{ asset: fixtureAudio.id, at: 0.4 }] },
    timeline: [
      {
        id: 'intro',
        duration: 2,
        visual: { type: 'title', headline: 'A better meeting', logo: fixtureLogo.id },
      },
      {
        id: 'talk',
        visual: { type: 'avatar', scene: 'podcast', angle: 'host', camera: { style: 'cinematic' } },
        speech: { text: 'Here is the product.', delivery: 'conversational' },
        transitionIn: { type: 'fade', duration: 0.3 },
        overlays: [{ type: 'lower-third', title: 'Matthew', subtitle: 'Fewzen' }],
      },
      {
        id: 'stats',
        duration: 3,
        visual: {
          type: 'graphic',
          template: 'bars',
          title: 'Outcomes',
          items: [{ label: 'Actions', value: 12 }],
        },
      },
      { id: 'break', duration: 0.5, visual: { type: 'spacer', color: '#112233' } },
    ],
    thumbnail: { sectionId: 'stats', at: 0.8 },
  }
  const plan = compileProduction(input, {
    getAsset: (id) => [fixtureAudio, fixtureLogo].find((item) => item.id === id),
  })
  assert.equal(plan.format.width, 1920)
  assert.equal(plan.sections[1].jobId, undefined)
  assert.equal(plan.sections[1].generation.scene, 'podcast')
  assert.equal(plan.sections[1].generation.angle, 'host')
  assert.equal(plan.sections[1].generation.voiceWorker, 'local')
  assert.equal(plan.sections[1].generation.videoWorker, 'runpod')
  assert.equal(plan.sections[1].generation.output.captions, false)
  assert.equal(plan.sections[1].generation.voice.delivery, 'conversational')
  assert.equal(plan.sections[1].overlays[0].type, 'lower-third')
  assert.equal(plan.audio.music.duck, true)
  assert.equal(plan.sections[2].visual.items[0].display, '12')
  assert.match(plan.sections[1].fingerprint, /^[a-f0-9]{64}$/)
  const changed = structuredClone(input)
  changed.timeline[1].visual.angle = 'direct'
  assert.notEqual(
    compileProduction(changed, {
      getAsset: (id) => [fixtureAudio, fixtureLogo].find((item) => item.id === id),
    }).sections[1].fingerprint,
    plan.sections[1].fingerprint,
  )
  const retitled = structuredClone(input)
  retitled.title = 'Another title'
  assert.equal(
    compileProduction(retitled, {
      getAsset: (id) => [fixtureAudio, fixtureLogo].find((item) => item.id === id),
    }).sections[1].fingerprint,
    plan.sections[1].fingerprint,
  )
})

test('timeline validation rejects ambiguous or unsafe sections', () => {
  const bad = (change, message) => {
    const input = sample()
    change(input)
    assert.throws(() => compileProduction(input), message)
  }
  bad((input) => {
    input.timeline[1].id = 'opening'
  }, /unique/)
  bad((input) => {
    input.timeline[1].id = '../escape'
  }, /lowercase/)
  bad((input) => {
    input.timeline[1].visual.scene = 'not-a-scene'
  }, /Unknown|Unavailable|available/)
  bad((input) => {
    input.timeline[0].transitionIn = { type: 'fade', duration: 1 }
  }, /first section/)
  bad((input) => {
    input.timeline[1].overlays = [{ type: 'text', text: 'Hi', size: 200 }]
  }, /18–140/)
  bad((input) => {
    input.timeline[1].visual.type = 'video'
    input.timeline[1].speech = {}
  }, /supported section visual/)
  bad((input) => {
    input.timeline[0].duration = 0.1
  }, /0.25/)
  bad((input) => {
    input.format = { width: 1280, height: 720, fps: 30 }
  }, /1920/)
  bad((input) => {
    input.audio = { music: { asset: 'media_cccccccccccccccccccccccc' } }
  }, /media asset|wrong media type/)
})

test('queues hold a production until clips finish and reuse unaffected sections on revision', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'fewzen-production-queue-'))
  const workers = []
  const q = queue(home, {
    cloud: { ready: () => true, current: () => ({ status: 'online' }), touch() {}, close() {} },
    load: { data: { freeGB: 10, cpu: 20, gpu: 20 }, close() {} },
    startWorker(_, [folder]) {
      const job = JSON.parse(readFileSync(join(folder, 'job.json'), 'utf8'))
      const result =
        job.kind === 'production'
          ? {
              files: { video: 'video.mp4' },
              duration: 3,
              sections: job.manifest.sections.map((section) => ({
                id: section.id,
                status: 'completed',
                progress: 100,
                duration: section.type === 'avatar' ? 2 : section.duration,
              })),
            }
          : { files: { video: 'film.mp4', audio: 'narration.wav', timing: 'timing.json' }, duration: 2 }
      writeFileSync(join(folder, 'result.json'), JSON.stringify(result))
      writeFileSync(
        join(folder, 'script.json'),
        JSON.stringify({ title: job.script?.title ?? job.title ?? 'Production' }),
      )
      const child = Object.assign(new EventEmitter(), { connected: true, send() {} })
      workers.push({ job, child, folder })
      return child
    },
  })
  t.after(async () => {
    q.close()
    await rm(home, { recursive: true, force: true })
  })
  const waitFor = async (count) => {
    for (let i = 0; i < 80 && workers.length < count; i++) await delay(50)
    assert.equal(workers.length, count)
  }
  const parent = q.submitProduction(sample())
  assert.equal(parent.job.kind, 'production')
  assert.equal(q.view(parent).segments[1].status, 'queued')
  await waitFor(1)
  const avatar = workers[0].job
  assert.equal(avatar.scene, 'podcast')
  assert.equal(avatar.voiceWorker, 'local')
  assert.equal(avatar.worker, 'runpod')
  assert.equal(avatar.script.lines[0].line, 'Welcome to Fewzen.')
  assert.equal(workers[1], undefined, 'Composition waits for the avatar render')
  // Hybrid generation uses prepare, cloud render and local compose stages.
  workers[0].child.emit('message', { stage: 'Animating', progress: 50 })
  for (let index = 0; index < 3; index++) {
    if (index) await waitFor(index + 1)
    workers[index].child.emit('close', 0)
  }
  await waitFor(4)
  assert.equal(workers[3].job.kind, 'production')
  assert.equal(q.view(parent).segments[1].status, 'completed')
  workers[3].child.emit('message', {
    stage: 'Section host',
    progress: 40,
    segment: { id: 'host', status: 'completed', progress: 100 },
  })
  workers[3].child.emit('close', 0)
  for (let i = 0; i < 40 && q.get(parent.id).status !== 'completed'; i++) await delay(25)
  const done = q.view(parent)
  assert.equal(done.status, 'completed')
  assert.equal(done.kind, 'production')
  assert.deepEqual(
    done.segments.map((item) => item.status),
    ['completed', 'completed'],
  )
  const previousAvatar = q.get(parent.id).job.manifest.sections[1].jobId

  const revised = q.regenerateProduction(parent.id, 'host', {
    overlays: [{ type: 'text', text: 'Revised', position: 'top-left' }],
  })
  await waitFor(5)
  // Changed visuals reuse the exact prior voice track while rendering anew.
  assert.equal(workers[4].job.recordingFrom, previousAvatar)
  assert.equal(workers[4].job.scene, 'podcast')
  for (let index = 0; index < 3; index++) {
    if (index) await waitFor(5 + index)
    workers[4 + index].child.emit('close', 0)
  }
  await waitFor(8)
  assert.equal(workers[7].job.kind, 'production')
  workers[7].child.emit('close', 0)
  for (let i = 0; i < 40 && q.get(revised.id).status !== 'completed'; i++) await delay(25)
  assert.equal(q.get(revised.id).status, 'completed')
  assert.notEqual(q.get(revised.id).job.manifest.sections[1].jobId, previousAvatar)

  // Changing a title keeps the existing avatar clip and only recomposes.
  const retitled = q.regenerateProduction(parent.id, 'opening', { visual: { headline: 'New opening' } })
  await waitFor(9)
  assert.equal(workers[8].job.kind, 'production')
  assert.equal(retitled.job.manifest.sections[1].jobId, previousAvatar)
  workers[8].child.emit('close', 0)
})

test('timeline renderer produces a 1080p master, captions, clips, thumbnail and reusable caches', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'fewzen-timeline-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  await mkdir(join(home, 'assets'), { recursive: true })
  await mkdir(join(home, 'jobs', 'avatar'), { recursive: true })
  await mkdir(join(home, 'jobs', 'prod'), { recursive: true })
  const run = (...args) => ffmpeg(args[0], args.slice(1), { maxBuffer: 4 << 20 })
  const avatar = join(home, 'jobs', 'avatar')
  await run(
    'ffmpeg',
    '-v',
    'error',
    '-y',
    '-f',
    'lavfi',
    '-i',
    'color=c=#355b78:s=640x360:d=0.8:r=30',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=260:duration=0.8',
    '-shortest',
    '-c:v',
    'libx264',
    '-pix_fmt',
    'yuv420p',
    '-c:a',
    'aac',
    join(avatar, 'film.mp4'),
  )
  await writeFile(
    join(avatar, 'timing.json'),
    JSON.stringify([{ reply: 0.08, end: 0.68, line: 'Short sample.' }]),
  )
  await writeFile(
    join(avatar, 'result.json'),
    JSON.stringify({ files: { video: 'film.mp4', audio: 'narration.wav', timing: 'timing.json' } }),
  )
  await run(
    'ffmpeg',
    '-v',
    'error',
    '-y',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=180:duration=8',
    '-ac',
    '2',
    join(home, 'assets', fixtureAudio.file),
  )
  await run(
    'ffmpeg',
    '-v',
    'error',
    '-y',
    '-f',
    'lavfi',
    '-i',
    'color=c=#45d6c2:s=320x120',
    '-frames:v',
    '1',
    '-update',
    '1',
    join(home, 'assets', fixtureLogo.file),
  )
  const videoAsset = {
    id: 'media_cccccccccccccccccccccccc',
    file: 'media_cccccccccccccccccccccccc.mp4',
    kind: 'video',
    duration: 1,
    width: 640,
    height: 360,
  }
  await run(
    'ffmpeg',
    '-v',
    'error',
    '-y',
    '-f',
    'lavfi',
    '-i',
    'color=c=#8b6b57:s=640x360:d=1:r=30',
    '-c:v',
    'libx264',
    '-pix_fmt',
    'yuv420p',
    join(home, 'assets', videoAsset.file),
  )
  const assets = {
    [fixtureAudio.id]: fixtureAudio,
    [fixtureLogo.id]: fixtureLogo,
    [videoAsset.id]: videoAsset,
  }
  const input = {
    title: 'Production fixture',
    audio: {
      music: { asset: fixtureAudio.id, gain: -27, fadeIn: 0.1, fadeOut: 0.1 },
      effects: [{ asset: fixtureAudio.id, at: 0.2, gain: -40 }],
    },
    timeline: [
      {
        id: 'opening',
        duration: 0.6,
        visual: {
          type: 'title',
          headline: 'Meetings, remembered.',
          subheadline: 'A Fewzen production',
          logo: fixtureLogo.id,
        },
      },
      {
        id: 'host',
        visual: { type: 'avatar', scene: 'podcast', angle: 'host' },
        speech: { text: 'Welcome to Fewzen.' },
        // Exercise a concat cut immediately before the demo's xfade.
        transitionIn: { type: 'cut' },
        overlays: [
          { type: 'lower-third', title: 'Matthew', subtitle: 'Fewzen', duration: 0.55, fade: 0.08 },
          { type: 'text', text: 'Product API', position: 'top-right', at: 0.1, duration: 0.5, fade: 0.08 },
        ],
      },
      {
        id: 'demo',
        duration: 0.6,
        visual: { type: 'screen', asset: videoAsset.id, fit: 'cover', zoom: 1.1, muted: true },
        transitionIn: { type: 'wipeleft', duration: 0.15 },
        overlays: [
          {
            type: 'callout',
            title: 'Live example',
            text: 'Subtitles, overlays and transitions',
            position: 'bottom-right',
            duration: 0.5,
            fade: 0.08,
          },
          { type: 'image', asset: fixtureLogo.id, width: 180, position: 'top-right', duration: 0.5 },
        ],
      },
      {
        id: 'facts',
        duration: 1,
        visual: {
          type: 'graphic',
          template: 'cards',
          title: 'What changed',
          items: [
            { title: 'Queue', text: 'Independent production sections' },
            { title: 'API', text: 'One timeline, useful files' },
          ],
        },
        transitionIn: { type: 'fadeblack', duration: 0.12 },
      },
    ],
    thumbnail: { sectionId: 'facts', at: 0.4 },
  }
  const compiled = compileProduction(input, { getAsset: (id) => assets[id] })
  compiled.sections.find((section) => section.id === 'host').jobId = 'avatar'
  await writeFile(
    join(home, 'jobs', 'prod', 'job.json'),
    JSON.stringify({ kind: 'production', manifest: compiled }),
  )
  const python = join(root, '.fewzen-avatar/lab/venv/bin/python')
  const render = () =>
    ffmpeg(python, ['-u', 'fewzen/generation/timeline.py', join(home, 'jobs', 'prod')], {
      cwd: root,
      maxBuffer: 8 << 20,
    })
  const output = await render()
  assert.match(output.stdout, /"stage": "completed"/)
  const result = JSON.parse(await readFile(join(home, 'jobs', 'prod', 'result.json'), 'utf8'))
  for (const name of [
    'video.mp4',
    'audio.m4a',
    'captions.srt',
    'captions.vtt',
    'timeline.json',
    'thumbnail.jpg',
    'download.zip',
    'section-host.mp4',
  ])
    assert.ok((await readFile(join(home, 'jobs', 'prod', name))).length > 0, name)
  assert.ok(Math.abs(result.duration - 2.73) < 0.08, String(result.duration))
  assert.equal(result.sections.find((section) => section.id === 'host').status, 'completed')
  const info = JSON.parse(
    (
      await ffmpeg('ffprobe', [
        '-v',
        'error',
        '-show_streams',
        '-show_format',
        '-of',
        'json',
        join(home, 'jobs', 'prod', 'video.mp4'),
      ])
    ).stdout,
  )
  const video = info.streams.find((stream) => stream.codec_type === 'video')
  assert.equal(video.width, 1920)
  assert.equal(video.height, 1080)
  assert.equal(video.r_frame_rate, '30/1')
  assert.ok(info.streams.some((stream) => stream.codec_type === 'audio'))
  assert.match(await readFile(join(home, 'jobs', 'prod', 'captions.srt'), 'utf8'), /Short sample\./)
  const entries = (await ffmpeg('unzip', ['-Z1', join(home, 'jobs', 'prod', 'download.zip')])).stdout
  assert.match(entries, /section-host\.mp4/)
  const again = await render()
  assert.match(again.stdout, /"stage": "completed"/)
  const cached = JSON.parse(await readFile(join(home, 'jobs', 'prod', 'result.json'), 'utf8'))
  assert.ok(
    cached.sections.every((section) => section.cached),
    'Second composition reuses normalized sections',
  )
})

test('media uploads are available to productions without exposing filesystem paths', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'fewzen-media-api-'))
  const svc = await start(home, 0)
  t.after(async () => {
    svc.close()
    await rm(home, { recursive: true, force: true })
  })
  await ffmpeg('ffmpeg', [
    '-v',
    'error',
    '-y',
    '-f',
    'lavfi',
    '-i',
    'color=c=#123456:s=320x180',
    '-frames:v',
    '1',
    '-update',
    '1',
    join(home, 'sample.png'),
  ])
  const bytes = await readFile(join(home, 'sample.png'))
  const response = await fetch(svc.url + '/v1/media', {
    method: 'POST',
    headers: { 'Content-Type': 'image/png', 'X-File-Name': 'sample.png' },
    body: bytes,
  })
  assert.equal(response.status, 201, await response.clone().text())
  const item = await response.json()
  assert.match(item.id, /^media_[a-f0-9]{24}$/)
  assert.equal(item.kind, 'image')
  assert.equal(item.width, 320)
  assert.equal(item.file, undefined)
  assert.equal(item.url, '/v1/media/' + item.id + '/content')
  const list = await (await fetch(svc.url + '/v1/media')).json()
  assert.equal(list.length, 1)
  const content = await fetch(svc.url + item.url)
  assert.equal(content.headers.get('content-type'), 'image/png')
  assert.deepEqual(Buffer.from(await content.arrayBuffer()), bytes)
  assert.ok(
    (await (await fetch(svc.url + '/v1/capabilities')).json()).production.sectionTypes.includes('screen'),
  )
  assert.equal((await (await fetch(svc.url + '/v1/productions')).json()).length, 0)
  const submitted = await fetch(svc.url + '/v1/productions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      title: 'Single-section smoke',
      timeline: [{ id: 'card', duration: 0.25, visual: { type: 'title', headline: 'Production API' } }],
    }),
  })
  assert.equal(submitted.status, 202)
  const production = await submitted.json()
  assert.equal(production.kind, 'production')
  let status = production
  for (let i = 0; i < 100 && !['completed', 'failed'].includes(status.status); i++) {
    await delay(100)
    status = await (await fetch(svc.url + '/v1/productions/' + production.id)).json()
  }
  assert.equal(status.status, 'completed', status.error)
  assert.match(status.files.video, /\/v1\/files\//)
  assert.equal((await fetch(svc.url + status.files.video)).status, 200)
  const clip = await fetch(svc.url + status.files.section_card, { headers: { Range: 'bytes=0-7' } })
  assert.equal(clip.status, 206)
  assert.equal((await clip.arrayBuffer()).byteLength, 8)
})
