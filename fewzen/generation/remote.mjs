import { shots, jpeg, shotPlan } from './scenes.mjs'
import { client, session } from './cloud.mjs'
import { randomUUID } from 'node:crypto'
import { createWriteStream, openSync, readSync, closeSync } from 'node:fs'
import { pipeline } from 'node:stream/promises'
import { stat, open, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { setTimeout as sleep } from 'node:timers/promises'

// Each non-final take contains an integral number of 25 fps frames.
// Prefer the middle of a speech pause so long scripts cut between words.
export function takes(seconds, timing, preroll = 0) {
  const clips = []
  const stops = timing.slice(1).map((row, i) => Math.round((row.reply + timing[i].end) * 12.5))
  const frames = Math.ceil(seconds * 25 - 1e-8)
  for (let start = 0; start < frames;) {
    const end =
      frames - start <= 750 - preroll
        ? frames
        : (stops.findLast((n) => n > start + 375 && n <= start + 725 - preroll) ?? start + 725 - preroll)
    clips.push({ start, end })
    start = end
  }
  return clips
}

async function pcm(path, { start, end }, preroll = 0) {
  const f = await open(path, 'r')
  try {
    const buf = Buffer.alloc((end - start) * 1280)
    const { bytesRead } = await f.read(buf, 0, buf.length, start * 1280)
    if (bytesRead <= buf.length - 1280) throw Error('Truncated narration')
    return (preroll ? Buffer.concat([Buffer.alloc(preroll * 1280), buf]) : buf).toString('base64')
  } finally {
    await f.close()
  }
}

export async function remote(job, { path, save, run, update }, s = session(), api = client(s)) {
  const supplied = job.voiceWorker === 'local'
  let lines = job.script.lines,
    sequence
  if (supplied) {
    await run('ffmpeg', [
      '-v',
      'error',
      '-y',
      '-i',
      path('narration.wav'),
      '-ar',
      '16000',
      '-ac',
      '1',
      '-f',
      's16le',
      path('part-speech.pcm'),
    ])
    const { size } = await stat(path('part-speech.pcm'))
    const rows = JSON.parse(await readFile(path('timing.json'), 'utf8'))
    // A short silent lead absorbs the model's initial turn toward the lens.
    // Discard it before concatenating so all saved timings stay on the narration clock.
    const preroll = job.scene === 'interview' ? 50 : 0
    if (job.angles?.length > 1) {
      // Only read the short windows around candidate edits, even on hour-long jobs.
      const fd = openSync(path('part-speech.pcm'), 'r')
      try {
        lines = shotPlan(Math.ceil(size / 1280), rows, (start, end) => {
          const buf = Buffer.alloc(end - start)
          if (readSync(fd, buf, 0, buf.length, start) !== buf.length) throw Error('Truncated edit window')
          return buf
        })
      } finally {
        closeSync(fd)
      }
    } else lines = takes(size / 32000, rows, preroll)
    if (job.scene) {
      if (!(await (await api()).json()).scenePortrait)
        throw Error('Upgrade RunPod worker for scene portraits')
      // Keep the original registration across retries and offline reframing.
      try {
        sequence = JSON.parse(await readFile(path('shots.json'), 'utf8'))
        lines = sequence
      } catch (e) {
        if (e.code !== 'ENOENT') throw e
        sequence = lines.map(({ start, end }, i) => {
          const angle = job.angles[i % job.angles.length]
          const shot = shots.find((s) => s.scene === job.scene && s.angle === angle)
          return {
            start,
            end,
            angle,
            preroll,
            crop: job.coverage === 'upper-body' ? (shot.bodyCrop ?? shot.crop) : shot.crop,
          }
        })
        await save('shots.json', JSON.stringify(sequence))
      }
    }
  }
  const timing = []
  const video = job.mode === 'video'
  let seconds = 0,
    voice = 0,
    render = 0,
    activeId,
    checkpoint,
    cancelled = false
  const stop = async () => {
    if (cancelled) return
    cancelled = true
    if (activeId) {
      try {
        await api('/' + activeId, 'DELETE', undefined, 4500)
        await rm(path(checkpoint), { force: true })
      } catch {} // Keep the request ID if cancellation could not be confirmed.
    }
    process.exit(2)
  }
  process.once('SIGTERM', stop)
  const read = async (name) =>
    JSON.parse(
      await readFile(path(name), 'utf8').catch((e) => {
        if (e.code !== 'ENOENT') throw e
        return 'null'
      }),
    )
  async function retry(task) {
    for (let i = 0; ; i++) {
      try {
        return await task()
      } catch (e) {
        if (i >= 4 || [401, 403, 404, 422].includes(e.status)) throw e
        await sleep(1200 * 2 ** i)
      }
    }
  }
  try {
    for (const [i, { line }] of lines.entries()) {
      const key = 'part-' + i
      const progress = (name, p) =>
        update(
          'Cloud · ' + name + (lines.length > 1 ? ' ' + (i + 1) + '/' + lines.length : ''),
          Math.round((supplied ? 16 : 4) + ((supplied ? 60 : 88) * (i + p / 100)) / lines.length),
        )
      let result = await read(key + '.json')
      if (!result) {
        checkpoint = '.' + key + '-request'
        const prev = await read(checkpoint)
        const requestId = prev?.pod === s.id ? prev.requestId : randomUUID().replaceAll('-', '')
        await save(checkpoint, JSON.stringify({ requestId, pod: s.id }))
        progress('Submitting', 0)
        const warmup = sequence?.[i]?.preroll ?? 0
        const source = supplied
          ? { pcm16: await pcm(path('part-speech.pcm'), lines[i], warmup) }
          : { text: line }
        if (job.scene) {
          const { angle, crop } = sequence[i]
          const shot = shots.find((s) => s.scene === job.scene && s.angle === angle)
          source.portrait = (await jpeg({ ...shot, crop: crop ?? shot.originalCrop })).toString('base64')
        }
        let j = await retry(async () =>
          (
            await api('', 'POST', { ...source, video, profile: job.profile, zoom: job.zoom, requestId })
          ).json(),
        )
        if (!/^[a-f0-9]{32}$/.test(j.id)) throw Error('Invalid cloud job ID')
        activeId = j.id
        while (j.status !== 'Ready') {
          if (['Failed', 'Cancelled', 'Cancelling'].includes(j.status)) {
            await rm(path(checkpoint), { force: true })
            throw Error('Cloud generation ' + j.status)
          }
          if (Date.now() > Date.parse(s.stopAt)) throw Error('GPU allocation expired')
          progress(j.status, j.progress)
          await sleep(1500)
          const list = await retry(async () => (await api()).json())
          j = list.jobs.find((row) => row.id === activeId)
          if (!j) throw Error('Cloud job missing')
        }
        progress('Downloading', 99)
        for (const ext of supplied ? ['mp4'] : video ? ['wav', 'mp4', 'srt'] : ['wav', 'srt']) {
          const name = key + '.' + ext
          await retry(async () => {
            const res = await api('/' + activeId + '/Matthew.' + ext, 'GET', undefined, 120000)
            await pipeline(res.body, createWriteStream(path(name + '.tmp'), { mode: 0o600 }))
            await rename(path(name + '.tmp'), path(name))
          })
        }
        if (warmup) {
          const dest = path(key + '.mp4')
          const trimmed = path(key + '.cut.mp4')
          await run('ffmpeg', [
            '-v',
            'error',
            '-y',
            '-i',
            dest,
            '-an',
            '-vf',
            'trim=start_frame=' + warmup + ',setpts=PTS-STARTPTS',
            '-c:v',
            'libx264',
            '-crf',
            '12',
            '-preset',
            'fast',
            trimmed,
          ])
          await rename(trimmed, dest)
        }
        result = { seconds: j.seconds - warmup / 25, voice: j.voice, render: j.render ?? 0 }
        if (!(result.seconds > 0)) throw Error('Invalid cloud duration')
        await save(key + '.json', JSON.stringify(result))
        await api('/' + activeId, 'DELETE').catch(() => {})
        activeId = null
      }
      if (supplied) {
        render += result.render
        continue
      }
      const subtitles = await readFile(path(key + '.srt'), 'utf8')
      const at = (t) => {
        const [h, m, s] = t.replace(',', '.').split(':').map(Number)
        return seconds + h * 3600 + m * 60 + s
      }
      for (const block of subtitles.trim().split(/\r?\n\r?\n/)) {
        const [, times, ...words] = block.split(/\r?\n/)
        const [reply, end] = times.split(' --> ').map(at)
        if (!Number.isFinite(reply + end)) throw Error('Invalid cloud captions')
        timing.push({ reply, end, line: words.join(' ') })
      }
      seconds += result.seconds
      voice += result.voice
      render += result.render
    }
    if (supplied) {
      await writeFile(
        path('clips.txt'),
        lines
          .map(({ start, end }, i) => 'file part-' + i + '.mp4\nduration ' + (end - start) / 25)
          .join('\n') + '\n',
      )
      await run('ffmpeg', [
        '-v',
        'error',
        '-y',
        '-f',
        'concat',
        '-safe',
        '1',
        '-i',
        path('clips.txt'),
        '-an',
        '-c:v',
        'copy',
        path('portrait.mp4'),
      ])
      process.send?.({ timing: { render: +render.toFixed(2) } })
      await rm(path('part-speech.pcm'), { force: true })
      return
    }
    update('Cloud · Assembling', 93)
    for (const [ext, dest] of video
      ? [
          ['wav', 'narration.wav'],
          ['mp4', 'film.mp4'],
        ]
      : [['wav', 'narration.wav']]) {
      const list = lines.map((_, i) => 'file part-' + i + '.' + ext).join('\n')
      await writeFile(path('clips.txt'), list + '\n')
      await run('ffmpeg', [
        '-v',
        'error',
        '-y',
        '-f',
        'concat',
        '-safe',
        '1',
        '-i',
        path('clips.txt'),
        '-c',
        'copy',
        path(dest),
      ])
    }
    await run('ffmpeg', [
      '-v',
      'error',
      '-y',
      '-i',
      path('narration.wav'),
      '-c:a',
      'aac',
      '-b:a',
      '160k',
      path('narration.m4a'),
    ])
    await save('timing.json', JSON.stringify(timing))
    process.send?.({ timing: { speech: +voice.toFixed(2), render: +render.toFixed(2) } })
  } finally {
    process.off('SIGTERM', stop)
  }
}
