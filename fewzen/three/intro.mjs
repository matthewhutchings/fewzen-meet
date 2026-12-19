// Render Matthew's measured homepage take with the current cinematic rig.
// The local routing below keeps the source recording off the shared API.
import { chromium } from 'playwright-core'
import { once } from 'node:events'
import { spawn } from 'node:child_process'
import { readFile, writeFile, mkdir, rename, copyFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { start } from './server.mjs'
const source = resolve('../../.fewzen-avatar/films/business-teh3Sw')
const dest = resolve('../../.fewzen-avatar/three-test/fewzen-intro')
await mkdir(dest, { recursive: true })
const lines = JSON.parse(await readFile(join(source, 'timing.json')))
if (lines.length !== 7 || !lines[0].line.includes('Matthew Hutchings'))
  throw Error('Expected the seven-line Fewzen homepage script')
for (const k of [0, 5, 6]) lines[k].expression = 'smile'
lines[1].expression = 'thinking'
const server = await start(0)
const browser = await chromium.launch({
  channel: 'chrome',
  headless: true,
  args: ['--enable-gpu', '--use-angle=metal', '--mute-audio'],
})
let encoder
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } })
  const base = 'http://127.0.0.1:' + server.address().port
  page.on('pageerror', (e) => console.error(e))
  await page.route(base + '/takes', (r) =>
    r.fulfill({ json: [{ id: 'intro', title: 'Meet Matthew Hutchings', video: false }] }),
  )
  await page.route(base + '/takes/intro/timing.json', (r) => r.fulfill({ json: lines }))
  await page.route(base + '/takes/intro/narration.wav', (r) =>
    r.fulfill({ path: join(source, 'narration.wav'), contentType: 'audio/wav' }),
  )
  await page.goto(base)
  await page.waitForFunction(() => window.lab?.ready, null, { timeout: 30000 })
  const duration = await page.evaluate(() => {
    window.lab.quality(true)
    window.lab.hairQuality(true)
    const canvas = document.createElement('canvas')
    canvas.width = 1920
    canvas.height = 1080
    const c = canvas.getContext('2d', { alpha: false })
    const paper = '#fffdf4',
      mint = '#baf1cb',
      forest = '#0d2923'
    const ease = (x) => ((x = Math.max(0, Math.min(1, x))), x * x * (3 - 2 * x))
    const write = (s, x, y, size, color = paper, style = 'sans', spacing = 0) => {
      c.fillStyle = color
      c.font =
        style === 'roman' || style === 'italic'
          ? (style === 'italic' ? 'italic ' : '') + size + 'px Georgia'
          : (style === 'bold' ? '700 ' : style === 'medium' ? '500 ' : '400 ') +
            size +
            'px "Helvetica Neue",Arial'
      c.letterSpacing = spacing + 'px'
      c.fillText(s, x, y)
    }
    const logo = (x, y, size) => {
      write('fewzen', x, y, size, paper, 'bold', -size * 0.065)
      const end = c.measureText('fewzen').width
      c.beginPath()
      c.arc(x + end + size * 0.14, y - size * 0.078, size * 0.083, 0, Math.PI * 2)
      c.fillStyle = mint
      c.fill()
    }
    const stroke = (x, y, u, v, w = 2, color = mint) => {
      c.lineWidth = w
      c.lineCap = 'round'
      c.strokeStyle = color
      c.beginPath()
      c.moveTo(x, y)
      c.lineTo(u, v)
      c.stroke()
    }
    const fade = (t, start, end, fn) => {
      const alpha = ease((t - start) / 0.4) * ease((end - t) / 0.32)
      if (!alpha) return
      c.save()
      c.globalAlpha *= alpha
      c.translate(0, (1 - ease((t - start) / 0.5)) * 18)
      fn()
      c.restore()
    }
    const gradient = c.createLinearGradient(0, 0, 1220, 0)
    gradient.addColorStop(0, 'rgba(7,32,26,.99)')
    gradient.addColorStop(0.51, 'rgba(10,38,31,.95)')
    gradient.addColorStop(0.7, 'rgba(12,38,31,.81)')
    gradient.addColorStop(1, 'rgba(13,33,28,0)')
    const x = 132
    function title(lines, size = 95) {
      const first = lines.length === 2 ? 515 : 453
      lines.forEach((s, i) =>
        write(
          s,
          x,
          first + i * size * 1.14,
          size,
          i === lines.length - 1 ? mint : paper,
          i === lines.length - 1 ? 'italic' : 'roman',
          -size * 0.038,
        ),
      )
    }
    window.renderIntro = (t, still = false) => {
      const angle = -3.1 + 1.9 * Math.sin(0.71 * t) + 1.05 * Math.cos(0.98 * t)
      const shot = window.lab.capture(t, angle, 0, 0, 'canvas', 'intro')
      c.drawImage(shot, 0, 0, 1920, 1080)
      c.fillStyle = gradient
      c.fillRect(0, 0, 1920, 1080)
      logo(x, 143, 66)
      fade(t, -0.1, 5.97, () => {
        write('Matthew', x, 478, 115, paper, 'roman', -5)
        write('Hutchings', x, 599, 115, paper, 'roman', -5)
        stroke(x + 3, 677, x + 3 + 76 * ease((t - 0.25) / 0.7), 677, 3)
        write('Founder, Fewzen', x + 108, 690, 41, mint, 'medium', -0.9)
      })
      fade(t, 5.86, 11.21, () => title(['How often do you', 'type the same', 'details?'], 92))
      fade(t, 11.1, 16.67, () => title(['Less admin.', 'Same software.'], 99))
      fade(t, 16.56, 23.84, () => {
        write('From notes to quote', x, 343, 79, paper, 'roman', -3.2)
        const entries = ['Your notes', 'AI drafts a quote', 'You check it', 'Follow-up reminder']
        const stops = [16.75, 18.55, 20.32, 21.55]
        entries.forEach((s, i) => {
          const y = 451 + i * 107
          const a = ease((t - stops[i]) / 0.36)
          if (i) stroke(x + 21, y - 81, x + 21, y - 81 + 55 * a, 2, '#74ae92')
          c.save()
          c.globalAlpha *= a
          c.beginPath()
          c.arc(x + 21, y, 20, 0, Math.PI * 2)
          c.fillStyle = mint
          c.fill()
          stroke(x + 12, y, x + 19, y + 7, 3, forest)
          stroke(x + 19, y + 7, x + 31, y - 8, 3, forest)
          write(s, x + 76 + 16 * (1 - a), y + 14, 43, paper, 'medium', -1)
          c.restore()
        })
      })
      fade(t, 23.72, 26.98, () => title(['Start with a', 'small change.'], 99))
      fade(t, 26.88, 30.7, () => title(['Custom software', 'when you need it.'], 88))
      fade(t, 30.6, 33.5, () => title(['What would you', 'make easier?'], 94))
      fade(t, 33.38, 41, () => {
        title(['Book a', 'free call.'], 111)
        write('30 minutes with Matthew', x + 3, 730, 40, paper, 'medium', -1)
        write('fewzen.com/book', x + 3, 804, 42, mint, 'bold', -1)
      })
      const end = ease((t - 38.62) / 0.65)
      if (end) {
        c.save()
        c.globalAlpha = end
        c.fillStyle = forest
        c.fillRect(0, 0, 1920, 1080)
        c.translate(0, 18 * (1 - end))
        c.textAlign = 'center'
        write('fewzen', 944, 452, 145, paper, 'bold', -9)
        c.beginPath()
        c.arc(944 + c.measureText('fewzen').width / 2 + 20, 440, 12, 0, Math.PI * 2)
        c.fillStyle = mint
        c.fill()
        write('Book a free 30-minute call', 960, 597, 61, paper, 'roman', -2)
        write('fewzen.com/book', 960, 704, 48, mint, 'bold', -1.5)
        c.restore()
      }
      return canvas.toDataURL(still ? 'image/png' : 'image/jpeg', 0.985).split(',')[1]
    }
    return Number(document.querySelector('#seek').max)
  })
  const frame = async (t, still = false) =>
    Buffer.from(await page.evaluate(([t, p]) => window.renderIntro(t, p), [t, still]), 'base64')
  if (process.argv.includes('--preview')) {
    for (const [i, t] of [2.6, 8.35, 12.1, 18.1, 22.78, 25.7, 28, 32, 35, 40].entries())
      await writeFile(join(dest, 'sample-' + i + '.png'), await frame(t, true))
  } else {
    await writeFile(join(dest, 'poster.png'), await frame(2.6, true))
    await copyFile(join(source, 'web/english.vtt'), join(dest, 'Fewzen.vtt'))
    const temp = join(dest, 'rendering.mp4')
    encoder = spawn(
      'ffmpeg',
      [
        '-loglevel',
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
        join(source, 'narration.wav'),
        '-i',
        join(dest, 'Fewzen.vtt'),
        '-map',
        '0:v',
        '-map',
        '1:a',
        '-map',
        '2:s',
        '-c:v',
        'libx264',
        '-preset',
        'fast',
        '-crf',
        '15',
        '-threads',
        '5',
        '-pix_fmt',
        'yuv420p',
        '-vf',
        'scale=out_color_matrix=bt709:out_range=tv',
        '-colorspace',
        'bt709',
        '-color_trc',
        'bt709',
        '-color_primaries',
        'bt709',
        '-af',
        'apad=pad_dur=1.4',
        '-c:a',
        'aac',
        '-b:a',
        '160k',
        '-ar',
        '48000',
        '-c:s',
        'mov_text',
        '-metadata:s:s:0',
        'language=eng',
        '-disposition:s:0',
        '0',
        '-movflags',
        '+faststart',
        temp,
      ],
      { stdio: ['pipe', 'ignore', 'inherit'] },
    )
    const done = once(encoder, 'close')
    const count = Math.round(duration * 30) + 42
    for (let i = 0; i < count; i++) {
      if (!encoder.stdin.write(await frame(i / 30))) await once(encoder.stdin, 'drain')
      if (i % 150 === 0) console.log(i, count)
    }
    encoder.stdin.end()
    if ((await done)[0]) throw Error('Encoding error')
    await rename(temp, join(dest, 'Fewzen-3D-intro.mp4'))
  }
} finally {
  encoder?.stdin.end()
  await browser.close()
  server.close()
}
