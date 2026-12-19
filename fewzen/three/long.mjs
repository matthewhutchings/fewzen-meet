import { motionTrack } from './motion-library.mjs'
import { alphaSegment } from './alpha.mjs'
const channels = new WeakMap()
import { chromium } from 'playwright-core'
import { planPerformance, windowPlan } from './performance.mjs'
import { start } from './server.mjs'
import { spawn, execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { createReadStream } from 'node:fs'
import { pipeline } from 'node:stream/promises'
import { readFile, writeFile, rename, mkdir } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createHash } from 'node:crypto'
const exec = promisify(execFile)
const ff = async (args, signal) =>
  (await exec('ffmpeg', ['-v', 'error', '-y', ...args], { encoding: 'buffer', maxBuffer: 8 << 20, signal }))
    .stdout
const profiles = {
  preview: [1280, 720, 3000000],
  standard: [1920, 1080, 6000000],
  cinematic: [1920, 1080, 9000000],
  '4k': [3840, 2160, 22500000],
}
export async function studio() {
  const frames = {}
  const server = await start(0, frames)
  let browser
  try {
    browser = await chromium.launch({
      channel: 'chrome',
      args: ['--enable-gpu', '--use-angle=metal', '--mute-audio', '--disable-background-timer-throttling'],
    })
    const page = await browser.newPage()
    channels.set(page, frames)
    page.on('pageerror', console.error)
    await page.goto('http://127.0.0.1:' + server.address().port + '/?offline')
    await page.waitForFunction(() => window.lab?.ready, null, { timeout: 60000 })
    return {
      page,
      async close() {
        await browser.close()
        server.close()
      },
    }
  } catch (e) {
    await browser?.close()
    server.close()
    throw e
  }
}
// Keep the GPU canvas in Chrome. Only compressed access units cross the browser boundary.
async function encode({
  rows,
  pcm,
  offset,
  width,
  height,
  quality,
  bitrate,
  first,
  length,
  edited,
  cinematic,
  followCamera,
  chapters,
  plan,
}) {
  const { lab } = window
  lab.segment(rows, pcm, offset, width, height, ['cinematic', '4k'].includes(quality), plan)
  const card = new OffscreenCanvas(width, height)
  const c = chapters.length ? card.getContext('2d', { alpha: false }) : null
  function composite(canvas, t) {
    const chapter = chapters.findLast((ch) => ch.start <= t)
    if (!chapter) return canvas
    const age = t - chapter.start
    const opacity = Math.min(1, age * 2, (8 - age) * 2)
    if (opacity <= 0) return canvas
    c.drawImage(canvas, 0, 0)
    c.save()
    c.scale(width / 1920, width / 1920)
    c.globalAlpha = opacity
    c.translate(76, 803 + 24 * (1 - opacity))
    c.font = '50px Georgia'
    const w = Math.min(1190, Math.max(510, c.measureText(chapter.title).width + 94))
    c.fillStyle = '#0d2923'
    c.beginPath()
    c.roundRect(0, 0, w, 176, 18)
    c.fill()
    c.fillStyle = '#baf1cb'
    c.font = 'bold 31px "Helvetica Neue",Arial'
    c.fillText(chapter.label, 44, 60)
    c.fillStyle = '#fffdf4'
    c.font = '50px Georgia'
    c.fillText(chapter.title, 44, 128, w - 88)
    c.restore()
    return card
  }
  const chunks = []
  let error
  const encoder = new VideoEncoder({
    output: (c) => {
      if (c.timestamp !== Math.round((chunks.length * 1e6) / 30) || (!chunks.length && c.type !== 'key'))
        error = Error('Unexpected frame timestamp')
      const bytes = new Uint8Array(c.byteLength)
      c.copyTo(bytes)
      chunks.push(bytes)
    },
    error: (e) => {
      error = e
    },
  })
  try {
    encoder.configure({
      codec: width > 1920 ? 'avc1.640033' : 'avc1.640029',
      width,
      height,
      bitrate,
      framerate: 30,
      latencyMode: 'realtime',
      hardwareAcceleration: 'prefer-hardware',
      avc: { format: 'annexb' },
    })
    for (let i = 0; i < length; i++) {
      while (encoder.encodeQueueSize >= 5 && !error) await new Promise((ok) => setTimeout(ok, 1))
      if (error) throw error
      const t = (first + i) / 30
      const canvas = lab.shot(t, edited, cinematic, followCamera, false)
      const frame = new VideoFrame(composite(canvas, t), { timestamp: Math.round((i * 1e6) / 30) })
      try {
        encoder.encode(frame, { keyFrame: i % 60 === 0 })
      } finally {
        frame.close()
      }
    }
    await encoder.flush()
    if (error) throw error
    if (chunks.length !== length) throw Error('Dropped frames ' + chunks.length + '/' + length)
    // Limit each protocol message, especially for UHD at 22.5 Mbps.
    window.encodedPart = new Blob(chunks)
    return window.encodedPart.size
  } finally {
    if (encoder.state !== 'closed') encoder.close()
  }
}
export async function render(
  page,
  dir,
  {
    quality = 'standard',
    edited = true,
    cinematic = false,
    followCamera = true,
    transparent = false,
    chapters = [],
    performance = {},
    signal,
    report = console.log,
  } = {},
) {
  if (transparent && chapters.length) throw Error('Alpha output requires a clean foreground')
  const [width, height, bitrate] = profiles[quality]
  const wav = join(dir, 'narration.wav')
  const timing = await readFile(join(dir, 'timing.json'), 'utf8')
  const rows = JSON.parse(timing)
  const signature = createHash('sha256')
  for await (const chunk of createReadStream(wav)) signature.update(chunk)
  for (const file of [
    'lab',
    'alpha',
    'camera',
    'speech',
    'performance',
    'portrait',
    'oral',
    'hands',
    'hair',
    'muscles',
    'groom',
    'skin',
  ]) {
    signature.update(await readFile(new URL('./' + file + '.mjs', import.meta.url)))
  }
  const duration = Number(
    (await exec('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', wav]))
      .stdout,
  )
  const count = Math.round(duration * 30)
  if (!count || !rows.length) throw Error('Missing audio or timing')
  const track = motionTrack(performance.motionClip)
  if (track) signature.update(JSON.stringify(track))
  const performancePlan = planPerformance(rows, duration, performance, track)
  const hash = signature
    .update(
      JSON.stringify([
        profiles[quality],
        quality,
        edited,
        cinematic,
        followCamera,
        transparent,
        timing,
        chapters,
        performance,
        encode.toString(),
      ]),
    )
    .digest('hex')
    .slice(0, 20)
  const cache = join(dir, '.video-' + hash)
  await mkdir(cache, { recursive: true })

  let rendered = 0
  const started = Date.now()
  for (let first = 0; first < count; first += 900) {
    signal?.throwIfAborted()
    const length = Math.min(count - first, 900)
    const name = first + (transparent ? '.mov' : '.h264'),
      part = join(cache, name)

    try {
      const check = await readFile(part + '.sha', 'utf8')
      const actual = createHash('sha256')
      for await (const chunk of createReadStream(part)) actual.update(chunk)
      if (check === actual.digest('hex')) {
        report({ done: first + length, count, reused: true })
        continue
      }
    } catch (e) {
      if (e.code !== 'ENOENT') throw e
    }
    const offset = Math.max(0, first / 30 - 2)
    const pcm = await ff(
      ['-ss', String(offset), '-i', wav, '-t', '34', '-ar', '24000', '-ac', '1', '-f', 'f32le', 'pipe:1'],
      signal,
    )
    const local = rows
      .filter((r) => r.end >= offset && r.reply < offset + 34)
      .map((r) => ({ ...r, reply: r.reply - offset, end: r.end - offset }))
    const params = {
      pcm: pcm.toString('base64'),
      rows: local,
      plan: windowPlan(performancePlan, first / 30, (first + length) / 30),
      offset,
      width,
      height,
      quality,
      bitrate,
      first,
      length,
      edited,
      cinematic,
      followCamera,
      chapters,
    }
    const digest = createHash('sha256')
    if (transparent) {
      await alphaSegment(page, channels.get(page), params, part + '.tmp', signal)
      for await (const block of createReadStream(part + '.tmp')) digest.update(block)
    } else {
      const size = await page.evaluate(encode, params)
      if (!size) throw Error('Empty video segment')
      const block = 4 * 1024 * 1024
      for (let i = 0; i < size; i += block) {
        const bytes = Buffer.from(
          await page.evaluate(
            async ([start, end]) =>
              new Uint8Array(await window.encodedPart.slice(start, end).arrayBuffer()).toBase64(),
            [i, i + block],
          ),
          'base64',
        )
        if (bytes.length !== Math.min(block, size - i)) throw Error('Truncated segment')
        digest.update(bytes)
        await writeFile(part + '.tmp', bytes, { flag: i ? 'a' : 'w' })
      }
      await page.evaluate(() => {
        delete window.encodedPart
      })
    }
    await rename(part + '.tmp', part)
    await writeFile(part + '.sha', digest.digest('hex'))
    rendered += length
    const elapsed = (Date.now() - started) / 1000
    report({
      done: first + length,
      count,
      fps: +(rendered / elapsed).toFixed(2),
      eta: Math.ceil(((count - first - length) * elapsed) / rendered),
      rss: Math.round(process.memoryUsage().rss / 1048576),
    })
  }
  const ext = transparent ? '.mov' : '.mp4'
  const temp = join(cache, 'out' + ext)
  const destination = join(dir, (edited ? 'film' : 'presenter') + ext)
  if (transparent) {
    const list = join(cache, 'parts.txt')
    await writeFile(
      list,
      Array.from({ length: Math.ceil(count / 900) }, (_, i) => "file '" + i * 900 + ".mov'").join('\n') +
        '\n',
    )
    await exec(
      'ffmpeg',
      [
        '-nostdin',
        '-y',
        '-v',
        'error',
        '-f',
        'concat',
        '-i',
        list,
        '-i',
        wav,
        '-map',
        '0:v',
        '-map',
        '1:a',
        '-c:v',
        'copy',
        '-c:a',
        'pcm_s16le',
        '-ar',
        '48000',
        temp,
      ],
      { signal },
    )
  } else {
    // Join the raw elementary stream under a single frame clock. Encode audio once.

    const child = spawn(
      'ffmpeg',
      [
        '-y',
        '-loglevel',
        'error',
        '-r',
        '30',
        '-f',
        'h264',
        '-i',
        'pipe:0',
        '-i',
        wav,
        '-map',
        '0:v',
        '-map',
        '1:a',
        '-c:v',
        'copy',
        '-c:a',
        'aac',
        '-b:a',
        '160k',
        '-ar',
        '48000',
        '-movflags',
        'faststart',
        temp,
      ],
      { stdio: ['pipe', 'ignore', 'inherit'], signal },
    )
    const done = new Promise((ok, no) => {
      child.once('error', no)
      child.once('close', (code) => (code ? no(Error('Mux failed ' + code)) : ok()))
      child.stdin.on('error', no)
    })
    async function* segments() {
      for (let i = 0; i < count; i += 900) yield* createReadStream(join(cache, i + '.h264'))
    }
    await Promise.all([done, pipeline(segments(), child.stdin, { signal })])
  }
  const streams = JSON.parse(
    (await exec('ffprobe', ['-v', 'error', '-show_streams', '-of', 'json', temp])).stdout,
  ).streams
  if (
    (transparent && !streams[0].pix_fmt.includes('yuva')) ||
    +streams[0].nb_frames !== count ||
    Math.abs(+streams[0].duration - duration) > 0.034 ||
    Math.abs(+streams[1].duration - duration) > 0.034
  )
    throw Error('Clock mismatch')
  await rename(temp, destination)
  return cache
}
if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const session = await studio()
  try {
    await render(session.page, resolve(process.argv[2]), {
      quality: process.argv[3],
      report: (e) => console.log(JSON.stringify({ ...e, time: Date.now() })),
    })
  } finally {
    await session.close()
  }
}
