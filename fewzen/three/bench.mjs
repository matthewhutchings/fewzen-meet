import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { chromium } from 'playwright-core'
import { resolve, join } from 'node:path'
import { mkdir, writeFile } from 'node:fs/promises'
import { start } from './server.mjs'
const dest = resolve('../../.fewzen-avatar/three-test')
await mkdir(dest, { recursive: true })
const server = await start(0)
const browser = await chromium.launch({
  channel: 'chrome',
  headless: true,
  ignoreDefaultArgs: ['--disable-gpu'],
  args: ['--enable-gpu', '--use-angle=metal', '--autoplay-policy=no-user-gesture-required', '--mute-audio'],
})
try {
  const page = await browser.newPage({ viewport: { width: 1460, height: 960 } })
  page.on('pageerror', (e) => console.error(e.stack))
  page.on('console', (msg) => {
    if (msg.type() === 'error' || (msg.type() === 'warning' && !msg.text().includes('normalized normal')))
      console.log(msg.text().slice(0, 240))
  })
  await page.goto('http://127.0.0.1:' + server.address().port)
  await page.waitForFunction(() => window.lab?.ready, null, { timeout: 10000 })
  const gpu = await page.evaluate(() => {
    const gl = document.querySelector('canvas').getContext('webgl2')
    return gl.getParameter(gl.getExtension('WEBGL_debug_renderer_info').UNMASKED_RENDERER_WEBGL)
  })
  console.log(gpu)
  await page.evaluate(() => window.lab.seek(1.5))
  await page.waitForFunction(() => document.querySelector('video').readyState >= 2)
  await page.screenshot({ path: join(dest, 'lab.png') })
  await page.evaluate(() => window.lab.mode(true))
  await page.locator('canvas').screenshot({ path: join(dest, 'sample.png') })
  await page.evaluate(() => {
    document.querySelector('#turn').value = -32
    window.lab.seek(13.2)
  })
  await page.locator('canvas').screenshot({ path: join(dest, 'side.png') })
  if (process.argv.includes('--hq')) await page.evaluate(() => window.lab.quality(true))
  if (process.argv.includes('--cinematic'))
    console.log('Cinematic hairs', await page.evaluate(() => window.lab.hairQuality(true)))
  if (process.argv.includes('--groom')) {
    for (const [k, [t, a, orbit, inspect]] of [
      [0, 0, 0, false],
      [13.2, 31, 0, false],
      [0.75, -30, 0, false],
      [0.8, 0, 0, true],
      [1.2, 0, 80, true],
      [0, 0, 180, false],
      [0, 0, 180, true],
      [5.16, 0, 0, false],
    ].entries()) {
      const frame = await page.evaluate(
        ([t, a, b, m]) => {
          window.lab.inspection(m, false, m)
          return window.lab.capture(t, a, b, 0, true)
        },
        [t, a, orbit, inspect],
      )
      await writeFile(join(dest, 'groom-' + k + '.png'), Buffer.from(frame, 'base64'))
    }
  }
  if (process.argv.includes('--face-detail')) {
    for (const [k, [t, angle]] of [
      [0, 0],
      [5.16, 0],
      [0.73, 0],
      [1.25, 37],
      [6.3, -37],
      [8.1, 0],
      [13.2, 0],
    ].entries()) {
      const png = await page.evaluate(([t, a]) => window.lab.capture(t, a, 0, 0, true, 'face'), [t, angle])
      await writeFile(join(dest, 'face-detail-' + k + '.png'), Buffer.from(png, 'base64'))
    }
  }
  if (process.argv.includes('--eye-detail')) {
    for (let k = 0; k < 24; k++) {
      const png = await page.evaluate((t) => window.lab.capture(t, 0, 0, 0, true, true), 5 + k / 60)
      await writeFile(join(dest, 'eye-detail-' + k + '.png'), Buffer.from(png, 'base64'))
    }
  }
  if (process.argv.includes('--eyes')) {
    for (const [i, t] of [
      1.77, 1.835, 1.86, 1.9, 1.94, 1.98, 2.02, 2.09, 1.9, 1.9, 5.16, 15.22,
    ].entries()) {
      const jpeg = await page.evaluate(
        ([t, a]) => window.lab.capture(t, a),
        [t, i === 8 ? 37 : i === 9 ? -37 : 0],
      )
      await writeFile(join(dest, 'lid-' + i + '.jpg'), Buffer.from(jpeg, 'base64'))
    }
  }
  if (process.argv.includes('--tongue')) {
    for (const [i, t] of [
      0.5, 0.733, 0.8, 2.266, 5.7, 5.77, 13.933, 14.2, 14.366, 0.733, 2.266, 14.366,
    ].entries()) {
      const jpeg = await page.evaluate(
        ([t, a]) => window.lab.capture(t, a),
        [t, i > 8 ? (i === 11 ? -29 : 30) : 0],
      )
      await writeFile(join(dest, 'tongue-' + i + '.jpg'), Buffer.from(jpeg, 'base64'))
    }
  }
  if (process.argv.includes('--speech')) {
    for (const [i, t] of [
      0.45, 0.72, 1.09, 1.775, 1.866, 2.08, 2.24, 4.09, 5.86, 11.14, 12.55, 13.1, 0.3, 2.24, 1.77, 1.86,
    ].entries()) {
      const jpeg = await page.evaluate(([t, a]) => window.lab.capture(t, a), [t, i >= 13 ? 34 : 0])
      await writeFile(join(dest, 'voice-' + i + '.jpg'), Buffer.from(jpeg, 'base64'))
    }
  }
  if (process.argv.includes('--angles')) {
    const clay = await page.evaluate(() => {
      window.lab.inspection(true)
      const data = window.lab.capture(2.7, 29)
      window.lab.inspection(false)
      return data
    })
    await writeFile(join(dest, 'clay.jpg'), Buffer.from(clay, 'base64'))
    for (const [name, t, angle] of [
      ['right', 2, 35],
      ['left', 0.6, -35],
      ['closing', 1.85, 12],
      ['talk', 0.55, 0],
      ['blink', 1.9, 0],
      ['quarter', 0.6, 20],
    ]) {
      const data = await page.evaluate(([t, angle]) => window.lab.capture(t, angle), [t, angle])
      await writeFile(join(dest, name + '.jpg'), Buffer.from(data, 'base64'))
    }
  }
  if (process.argv.includes('--neck')) {
    for (const [name, turn, orbit, tilt] of [
      ['twist', 50, 0, 0],
      ['reverse', -50, 0, 0],
      ['sideNeck', 50, 50, 0],
      ['backNeck', 50, 150, 0],
      ['chin', 20, 0, -32],
      ['nape', 0, 180, 0],
    ]) {
      const jpeg = await page.evaluate(
        ([t, a, b]) => window.lab.capture(0.57, t, a, b),
        [turn, orbit, tilt],
      )
      await writeFile(join(dest, name + '.jpg'), Buffer.from(jpeg, 'base64'))
    }
  }
  if (process.argv.includes('--review')) {
    for (const [a, b] of [
      ...Array.from({ length: 12 }, (_, i) => [i * 30, 0]),
      [0, 70],
      [180, 40],
      [35, -28],
    ]) {
      const data = await page.evaluate(([a, b]) => window.lab.capture(0, 0, a, b), [a, b])
      await writeFile(join(dest, 'orbit-' + a + '-' + b + '.jpg'), Buffer.from(data, 'base64'))
    }
  }
  const tour = process.argv.includes('--hair-tour')
  if (process.argv.includes('--muscles') || tour) {
    const folder = resolve('../../.fewzen-avatar/films/business-1HjKcF')
    const ff = spawn(
      'ffmpeg',
      [
        '-v',
        'error',
        '-y',
        '-f',
        'image2pipe',
        '-framerate',
        '30',
        '-c:v',
        'mjpeg',
        '-i',
        'pipe:0',
        '-i',
        join(folder, 'narration.wav'),
        '-c:v',
        'libx264',
        '-crf',
        '14',
        '-threads',
        '4',
        '-pix_fmt',
        'yuv420p',
        '-c:a',
        'aac',
        '-b:a',
        '160k',
        '-movflags',
        '+faststart',
        join(dest, tour ? 'Matthew-hair-tour.mp4' : 'Matthew-muscles.mp4'),
      ],
      { stdio: ['pipe', 'ignore', 'inherit'] },
    )
    const done = once(ff, 'close')
    const count = Math.round(30 * (await page.evaluate(() => Number(document.querySelector('#seek').max))))
    for (let n = 0; n < count; n++) {
      const frame = await page.evaluate(
        ([t, tour]) => {
          const canvas = document.createElement('canvas')
          canvas.width = tour ? 1680 : 1120
          canvas.height = tour ? 1080 : 720
          const ctx = canvas.getContext('2d')
          const angle = (tour ? 24 : 39) * Math.sin((t * Math.PI) / 4)
          const phase = Math.max(0, Math.min(1, (t - 3) / 10))
          const orbit = tour ? 360 * phase * phase * (3 - 2 * phase) : 0
          for (const k of [0, 1]) {
            window.lab.inspection(!!k, !!k && !tour, !!k && tour)
            const view = window.lab.capture(t, angle, orbit, 0, 'canvas')
            const scale = view.width / 1280
            ctx.drawImage(
              view,
              360 * scale,
              0,
              560 * scale,
              720 * scale,
              (canvas.width * k) / 2,
              0,
              canvas.width / 2,
              canvas.height,
            )
          }
          return canvas.toDataURL('image/jpeg', 0.98).split(',')[1]
        },
        [n / 30, tour],
      )
      if (!ff.stdin.write(Buffer.from(frame, 'base64'))) await once(ff.stdin, 'drain')
    }
    ff.stdin.end()
    if ((await done)[0] !== 0) throw Error('Inspection preview encoding failed')
    await page.evaluate(() => window.lab.inspection(false))
  }
  if (process.argv.includes('--movie')) {
    const source = resolve('../../.fewzen-avatar/films/business-1HjKcF')
    if ((await page.locator('#take').inputValue()) !== 'What happens after the call?')
      throw Error('Select the preferred reference film')
    const orbit = process.argv.includes('--orbit')
    const neckMotion = process.argv.includes('--neck-motion')
    const turntable = process.argv.includes('--turntable')
    const lossless = process.argv.includes('--hq')
    const ff = spawn(
      'ffmpeg',
      [
        '-v',
        'error',
        '-y',
        '-f',
        'image2pipe',
        '-framerate',
        '30',
        '-c:v',
        lossless ? 'png' : 'mjpeg',
        '-i',
        'pipe:0',
        '-i',
        join(source, 'narration.wav'),
        '-c:v',
        'libx264',
        '-threads',
        '4',
        '-crf',
        lossless ? '14' : '16',
        '-pix_fmt',
        'yuv420p',
        ...(orbit ? ['-an'] : []),
        '-c:a',
        'aac',
        '-b:a',
        '160k',
        '-movflags',
        '+faststart',
        join(
          dest,
          orbit
            ? process.argv.includes('--hq')
              ? 'Matthew-360-HQ.mp4'
              : 'Matthew-360.mp4'
            : neckMotion
              ? 'Matthew-neck-motion.mp4'
              : turntable
                ? 'Matthew-angles.mp4'
                : process.argv.includes('--cinematic')
                  ? 'Matthew-cinematic.mp4'
                  : 'Matthew-3D.mp4',
        ),
      ],
      { stdio: ['pipe', 'ignore', 'inherit'] },
    )
    const done = once(ff, 'close')
    const count = Math.round(30 * (await page.evaluate(() => Number(document.querySelector('#seek').max))))
    for (let n = 0; n < (orbit ? 360 : count); n++) {
      const frame = await page.evaluate(
        ([t, turn, orbit, neckMotion, png]) => {
          if (neckMotion)
            return window.lab.capture(t, 48 * Math.sin((t * Math.PI) / 4), t < 8 ? 0 : 180, 0, png)
          if (orbit) return window.lab.capture(0, 0, (360 * t) / 12, 0, png)
          const angle = turn ? 29 * Math.sin((2 * Math.PI * t) / 8) : 0
          if (turn) window.lab.inspection(t >= 8)
          return window.lab.capture(t, angle, 0, 0, png)
        },
        [n / 30, turntable, orbit, neckMotion, lossless],
      )
      if (!ff.stdin.write(Buffer.from(frame, 'base64'))) await once(ff.stdin, 'drain')
    }
    ff.stdin.end()
    if ((await done)[0] !== 0) throw Error('Encoding failed')
  }
  if (!process.argv.includes('--quick')) {
    await page.evaluate(() => (document.querySelector('#turn').value = 0))
    const data = { gpu, runs: [] }
    for (const solo of process.argv.includes('--export') ? [] : [true, false]) {
      await page.evaluate(async (solo) => {
        window.lab.mode(solo)
        await window.lab.benchmark()
      }, solo)
      await page.waitForFunction(() => window.lab.report, null, { timeout: 35000 })
      const run = await page.evaluate(() => window.lab.report)
      data.runs.push(run)
      console.log(run)
      await writeFile(join(dest, 'benchmark.json'), JSON.stringify(data, null, 2))
    }
    if (!process.argv.includes('--export') && !process.argv.includes('--playback-only')) {
      data.live = []
      for (const text of [
        'Hello, welcome to Fewzen.',
        'You decide what gets sent.',
        'What would you like to do next?',
        'Can we take a look at that together?',
      ]) {
        await page.evaluate((text) => window.lab.speak(text), text)
        await page.waitForFunction(() => window.lab.live.result !== null)
        const r = await page.evaluate(() => window.lab.live.result)
        console.log('Live', r)
        data.live.push({ text, ...r })
        await writeFile(join(dest, 'benchmark.json'), JSON.stringify(data, null, 2))
      }
    }
    await page.evaluate(() => window.lab.seek(0))
    const download = page.waitForEvent('download', { timeout: 90000 })
    await page.locator('#save').click()
    await (
      await download
    ).saveAs(join(dest, process.argv.includes('--cinematic') ? 'Matthew-cinematic.glb' : 'Matthew-3D.glb'))
  }
} finally {
  await browser.close()
  server.close()
}
