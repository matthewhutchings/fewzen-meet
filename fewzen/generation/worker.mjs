import { shots } from './scenes.mjs'
import { renderScene } from './scene-video.mjs'
import { remote } from './remote.mjs'
import { createInterface } from 'node:readline'
import { captionCues } from './captions.mjs'
import { spawn, execFileSync } from 'node:child_process'
import { readdir, copyFile, readFile, writeFile, rename, stat, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { review } from '../lab/film_review.mjs'
import { draftScript } from '../lab/film.mjs'
import { resolveJob, tuned, voiceMessage } from './options.mjs'

// Stop the entire isolated render group if the queue process disappears.
if (process.send) process.on('disconnect', () => process.kill(-process.pid, 'SIGTERM')).channel.unref()
const local = resolve('.fewzen-avatar')
const dir = process.argv[2]
const path = (name) => join(dir, name)
const read = async (name) => JSON.parse(await readFile(path(name), 'utf8'))
const update = (stage, progress) => process.send?.({ stage, progress })
const save = async (name, data) => {
  await writeFile(path(name + '.tmp'), data)
  await rename(path(name + '.tmp'), path(name))
}
async function reuse(id, names) {
  if (!id) return false
  try {
    for (const name of names) await copyFile(resolve(dir, '..', id, name), path(name))
    return true
  } catch (e) {
    if (e.code === 'ENOENT') return false
    throw e
  }
}
async function stage(name, task) {
  const begin = Date.now()
  const marker = path('.' + name + '-done')
  const skipped = await stat(marker).catch(() => false)
  let reuse = skipped ? 'checkpoint' : null
  if (!skipped) {
    reuse = await task()
    await writeFile(marker, '')
  }
  process.send?.({
    timing: { [name]: (Date.now() - begin) / 1000 },
    reused: reuse ? name + ' ' + reuse : undefined,
  })
}
async function run(bin, args, onLine) {
  const child = spawn(bin, args, { stdio: ['ignore', 'pipe', onLine ? 'pipe' : 'inherit'] })
  if (onLine) createInterface({ input: child.stderr }).on('line', (line) => {
    console.error(line)
    onLine(line)
  })
  let editStart,
    view = 0
  const views = args.includes('both') ? 2 : 1
  createInterface({ input: child.stdout }).on('line', (line) => {
    console.log(line)
    if (onLine) return onLine(line)
    if (line === 'Rendering portrait') update(line, 30)
    const m = line.match(/(Face|line) (\d+)\/(\d+)(?: · ([\d.]+)s)?/)
    if (m?.[1] === 'Face' && +m[4] > 0) {
      const fps = m[2] / m[4]
      process.send?.({
        stage: 'Animating',
        progress: Math.round(20 + (60 * m[2]) / m[3]),
        renderFps: +fps.toFixed(2),
        etaSeconds: Math.ceil((m[3] - m[2]) / fps),
      })
      return
    }
    if (m)
      update(
        m[1] === 'Face' ? 'Animating' : 'Narrating',
        Math.round(m[1] === 'Face' ? 20 + (60 * m[2]) / m[3] : 4 + (11 * m[2]) / m[3]),
      )
    if (line.startsWith('Rendered ')) {
      editStart = Date.now()
      update('Editing', 80)
    }
    if (!editStart) return
    if (line.includes(' frames in ')) view++
    const frames = line.match(/^(\d+)\/(\d+) frames$/)
    if (frames) {
      const total = views * frames[2]
      const done = view * frames[2] + Number(frames[1])
      const fps = (done * 1000) / Math.max(1, Date.now() - editStart)
      process.send?.({
        stage: 'Editing',
        progress: 80 + Math.round((12 * done) / total),
        renderFps: +fps.toFixed(1),
        etaSeconds: Math.ceil((total - done) / fps),
      })
    }
  })
  await new Promise((ok, fail) => {
    child.once('error', fail)
    child.once('close', (code) => (code === 0 ? ok() : fail(Error('Stage failed with exit ' + code))))
  })
}
function stamp(t) {
  const n = Math.round(t * 1000)
  return new Date(n).toISOString().slice(11, 23)
}
function requestRender(kind = 'render3d') {
  return new Promise((resolve, reject) => {
    process.channel.ref()
    process.once('message', ({ error }) => {
      process.channel.unref()
      if (error) reject(Error(error))
      else resolve()
    })
    process.send({ [kind]: true })
  })
}
async function produce(job) {
  if (job.mode !== 'script' && !tuned(job)) throw Error(voiceMessage)
  const cloud = job.worker === 'runpod'
  const portraitFiles = job.scene ? ['portrait.mp4', 'shots.json'] : ['portrait.mp4']
  const hybrid = cloud && job.voiceWorker === 'local'
  const files = { script: 'script.json', transcript: 'script.txt' }
  if (!hybrid || job.prepareOnly) update('Preparing script', 2)
  if (!hybrid || job.prepareOnly)
    await stage('draft', async () => {
      let script = job.script
      if (job.recordingFrom) {
        const previous = JSON.parse(
          await readFile(resolve(dir, '..', job.recordingFrom, 'script.json'), 'utf8'),
        )
        script = { ...previous, title: job.script.title, engine: 'neural', portrait: 'business' }
      }
      if (job.brief) {
        const source =
          script.source ?? JSON.parse(await readFile(join(local, 'films/pilot/catalogue.json'), 'utf8'))
        const draft = await draftScript(source, job.brief, fetch, script.language, job.speech?.delivery)
        script = resolveJob(
          {
            ...script,
            ...(hybrid ? { engine: '3d' } : {}),
            source: draft.source,
            title: script.title === 'Untitled film' ? draft.title : script.title,
            voice: {
              name: script.voice,
              generator: job.speech?.generator,
              delivery: job.speech?.delivery,
              takes: job.speech?.takes,
            },
            lines: draft.lines,
            preset: job.preset,
          },
          { neural: hybrid },
        ).script
        if (hybrid) script.engine = 'neural'
      }
      await save(
        'script.json',
        JSON.stringify(
          {
            ...script,
            scene: job.scene,
            angles: job.angles,
            speech: job.speech,
            mastering: job.mastering,
            performance: job.performance,
          },
          null,
          2,
        ) + '\n',
      )
      await save('script.txt', script.lines.map((r) => r.line).join('\n\n') + '\n')
    })
  const { portrait, engine, mouth } = await read('script.json')
  let duration
  if (job.mode !== 'script') {
    if (!hybrid || job.prepareOnly) {
      update('Narrating', 4)
      await stage('audio', async () => {
        if (job.recordingFrom) {
          if (
            !(await reuse(job.recordingFrom, ['timing.json', 'voice.wav', 'narration.wav', 'narration.m4a']))
          )
            throw Error('Original recording unavailable')
          return 'saved recording'
        }
        if (await reuse(job.reuseAudio, ['timing.json', 'voice.wav', 'narration.wav', 'narration.m4a']))
          return 'cache'
        if (process.env.FEWZEN_POOL) return requestRender('voice')
        await run(join(local, 'matthew/ming/env/bin/python'), [
          '-u',
          'fewzen/lab/film_voice.py',
          path('script.json'),
          dir,
        ])
      })
    }
    const timing = await read('timing.json')
    duration = Number(
      execFileSync('ffprobe', [
        '-v',
        'error',
        '-show_entries',
        'format=duration',
        '-of',
        'csv=p=0',
        path('narration.wav'),
      ]),
    )
    if (!(duration > 0 && timing.length)) throw Error('Incomplete narration')
    if (job.prepareOnly) {
      // Reframe a previously downloaded portrait without another paid inference.
      if (job.recordingFrom && !job.newPerformance && (await reuse(job.recordingFrom, portraitFiles)))
        await writeFile(path('.cloud-done'), '')
      return
    }
    files.timing = 'timing.json'
    if (job.audio) Object.assign(files, { audio: 'narration.wav', aac: 'narration.m4a', voice: 'voice.wav' })
    if (job.captions) {
      for (const ext of ['vtt', 'srt']) {
        const time = (t) => (ext === 'vtt' ? stamp(t) : stamp(t).replace('.', ','))
        const blocks = (!cloud && engine === '3d' ? captionCues(timing) : timing).map(
          ({ reply, end, line }, i) =>
            [
              i + 1,
              time(reply) + ' --> ' + time(end),
              line.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;'),
            ].join('\n'),
        )
        files[ext] = 'captions.' + ext
        await save(files[ext], (ext === 'vtt' ? 'WEBVTT\n\n' : '') + blocks.join('\n\n') + '\n')
      }
    }
  }
  if (job.mode === 'video') {
    const film = job.background === 'transparent' ? 'film.mov' : 'film.mp4',
      presenter = job.background === 'transparent' ? 'presenter.mov' : 'presenter.mp4'
    if (!cloud) {
      if (process.env.FEWZEN_POOL) await requestRender('videoSlot')
      update('Animating', 20)
      const room = job.room ? ['--room', resolve(dir, '..', '..', 'assets', job.room + '.jpg')] : []
      const ext = job.background === 'transparent' ? '.mov' : '.mp4'

      await stage('video', async () => {
        const videos = job.camera === 'both' ? [presenter, film] : [job.camera === 'fixed' ? presenter : film]
        const reused = await reuse(job.reuseVideo, videos)
        if (!reused) {
          if (engine === '3d') await requestRender()
          else
            await run(join(local, 'env/bin/python'), [
              '-u',
              'fewzen/lab/film.py',
              dir,
              '--portrait',
              portrait,
              '--engine',
              engine,
              '--mouth',
              mouth,
              '--camera',
              job.camera,
              '--encoder',
              job.encoder ?? 'software',
              ...room,
            ])
        }
        const width = job.quality === 'preview' ? 1280 : job.quality === '4k' ? 3840 : 1920
        for (const name of videos) {
          const streams = JSON.parse(
            execFileSync('ffprobe', ['-v', 'error', '-show_streams', '-of', 'json', path(name)]),
          ).streams
          if (
            !streams.some((s) => s.codec_type === 'audio') ||
            !streams.some(
              (s) =>
                (ext !== '.mov' || s.pix_fmt?.startsWith('yuva')) &&
                s.width === width &&
                s.height === (width * 9) / 16 &&
                Math.abs(Number(s.duration) - duration) < 0.5,
            )
          )
            throw Error('Incomplete video')
        }
        return reused ? 'cache' : null
      })
      if (engine === '3d') {
        for (const file of await readdir(dir))
          if (/^\.video-[0-9a-f]{20}$/.test(file)) await rm(path(file), { recursive: true, force: true })
      }
    } else {
      const views = job.camera === 'both' ? [film, presenter] : [job.camera === 'fixed' ? presenter : film]
      if (hybrid) {
        if (job.renderOnly || !process.env.FEWZEN_POOL)
          await stage('cloud', async () => {
            if (await reuse(job.reuseVideo, portraitFiles)) return 'cache'
            await remote(job, { path, save, run, update })
          })
        if (job.renderOnly) return
        await stage('compose', async () => {
          if (await reuse(job.reuseVideo, views)) return 'cache'
          if (job.scene) {
            const sequence = (await read('shots.json')).map(({ start, angle, crop }) => {
              const { file, originalCrop } = shots.find((s) => s.scene === job.scene && s.angle === angle)
              return { start, file, originalCrop, crop: crop ?? originalCrop }
            })
            await save('composition.json', JSON.stringify(sequence))
          }
          update('Checking lip sync', 77)
          await run(join(local, 'env/bin/python'), ['fewzen/generation/alignment.py', dir])
          const { hold } = await read('alignment.json')
          for (const [i, name] of views.entries()) {
            update('Compositing ' + (i + 1) + '/' + views.length, 78 + 8 * i)
            await run(join(local, 'env/bin/python'), [
              'fewzen/runpod/wide.py',
              path('portrait.mp4'),
              path(name),
              ...(job.scene ? ['--sequence', path('composition.json')] : []),
              '--hold',
              String(hold),
              '--narration',
              path('narration.wav'),
              '--timing',
              path('timing.json'),
              '--zoom',
              String(job.zoom),
              '--camera',
              name === presenter ? 'fixed' : job.camera === 'both' ? 'edited' : job.camera,
              ...(job.tracking ? ['--tracking'] : []),
              ...(job.background === 'transparent' ? ['--transparent'] : []),
              ...(job.room
                ? ['--custom', '--room', resolve(dir, '..', '..', 'assets', job.room + '.jpg')]
                : []),
            ])
          }
        })
      }
      for (const name of views) {
        const probe = JSON.parse(
          execFileSync('ffprobe', ['-v', 'error', '-show_streams', '-of', 'json', path(name)]),
        )
        const v = probe.streams.find((x) => x.codec_type === 'video')
        if (
          !probe.streams.some((x) => x.codec_type === 'audio') ||
          v?.width !== (job.profile === 'studio' ? 512 : 1920) ||
          v?.height !== (job.profile === 'studio' ? 512 : 1080) ||
          !Number.isFinite(+v.duration) ||
          Math.abs(+v.duration - duration) > 0.5
        )
          throw Error('Incomplete cloud video')
      }
    }
    update('Creating preview', 94)
    if (job.scene) files.shots = 'shots.json'
    if (job.camera !== 'fixed') files.video = film
    if (['fixed', 'both'].includes(job.camera)) files.presenter = presenter
    if (job.review) {
      files.review = 'review.html'
      await review(path(files.review), [{ folder: dir, portrait }])
    }
    files.thumbnail = 'thumbnail.jpg'
    await run('ffmpeg', [
      '-loglevel',
      'error',
      '-y',
      '-ss',
      '0.3',
      '-i',
      path(files.video ?? files.presenter),
      '-frames:v',
      '1',
      '-q:v',
      '3',
      path(files.thumbnail),
    ])
  }
  update('Packing files', 97)
  for (const name of Object.values(files)) if (!(await stat(path(name))).size) throw Error('Empty ' + name)
  await rm(path('download.zip'), { force: true })
  await run('/usr/bin/zip', [
    '-q',
    '-j',
    '-n',
    '.mp4:.mov:.jpg:.m4a',
    path('download.zip'),
    ...Object.values(files).map(path),
  ])
  files.bundle = 'download.zip'
  if (engine === '3d' || hybrid) await rm(path('.speech'), { force: true, recursive: true })
  if (cloud)
    for (const file of await readdir(dir))
      if (/^\.?part-\d+[.-]/.test(file)) await rm(path(file), { force: true })
  await save('result.json', JSON.stringify({ files, duration }))
}

async function produceVisual(job) {
  if (job.worker !== 'local') throw Error('Image and scene requests run on this Mac only')
  const portrait = async () => {
    update('Loading local image model', 4)
    await run(join(local, 'images/venv/bin/python'), ['-u', 'fewzen/generation/portrait_image.py', dir])
  }
  let files
  if (job.sceneVideo) {
    files = await renderScene(job, { path, run, update, stage, portrait })
  } else {
    await stage('image', portrait)
    files = { image: 'portrait.png', thumbnail: 'preview.jpg' }
  }
  update('Packing files', 96)
  await rm(path('download.zip'), { force: true })
  await run('/usr/bin/zip', ['-j', '-q', '-0', path('download.zip'), ...Object.values(files).map(path)])
  files.bundle = 'download.zip'
  await save('result.json', JSON.stringify({ files, duration: job.sceneVideo?.seconds }))
}

async function produceProduction(job) {
  update('Composing timeline', 1)
  const child = spawn(join(local, 'lab/venv/bin/python'), ['-u', 'fewzen/generation/timeline.py', dir], {
    stdio: ['ignore', 'pipe', 'inherit'],
  })
  createInterface({ input: child.stdout }).on('line', (line) => {
    if (line.startsWith('@@PROGRESS ')) {
      const message = JSON.parse(line.slice(11))
      process.send?.(message)
    } else console.log(line)
  })
  await new Promise((ok, fail) => {
    child.once('error', fail)
    child.once('close', (code) => (code === 0 ? ok() : fail(Error('Timeline composition failed'))))
  })
}

try {
  const job = await read('job.json')
  if (job.kind === 'production') await produceProduction(job)
  else if (job.mode === 'image' || job.sceneVideo) await produceVisual(job)
  else await produce(job)
} catch (e) {
  console.error(e)
  process.exitCode = 1
}
