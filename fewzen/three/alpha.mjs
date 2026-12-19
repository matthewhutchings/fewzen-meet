import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'

// Accept RGBA frames only during a local offline render. The lab server
// checks host and origin, and the endpoint is unique to this segment.
export async function alphaSegment(page, frames, params, file, signal) {
  const { width, height, length } = params
  const child = spawn(
    'ffmpeg',
    [
      '-nostdin',
      '-v',
      'error',
      '-y',
      '-f',
      'rawvideo',
      '-pixel_format',
      'rgba',
      '-video_size',
      width + 'x' + height,
      '-framerate',
      '30',
      '-i',
      'pipe:0',
      '-pix_fmt',
      'bgra',
      '-c:v',
      'prores_videotoolbox',
      '-profile:v',
      '4444',
      '-allow_sw',
      '1',
      '-f',
      'mov',
      file,
    ],
    { stdio: ['pipe', 'ignore', 'inherit'], signal },
  )
  let received = 0
  const done = once(child, 'close').then(([code]) => {
    if (code !== 0) throw Error('Alpha encoder failed: ' + code)
  })
  const failure = new Promise((_, reject) => child.stdin.once('error', reject))
  frames.path = '/frame-' + randomUUID()
  frames.receive = async (req, res) => {
    if (
      Number(req.headers['content-length']) !== width * height * 4 ||
      req.headers['x-frame'] !== String(received)
    ) {
      res.writeHead(400)
      res.end()
      return
    }
    try {
      for await (const chunk of req)
        if (!child.stdin.write(chunk)) await once(child.stdin, 'drain', { signal })
      received++
      res.writeHead(204)
      res.end()
    } catch {
      res.destroy()
    }
  }
  try {
    const drawing = page
      .evaluate(
        async ({
          rows,
          pcm,
          offset,
          width,
          height,
          quality,
          plan,
          first,
          length,
          edited,
          cinematic,
          followCamera,
          path,
        }) => {
          const { lab } = window
          lab.segment(rows, pcm, offset, width, height, ['cinematic', '4k'].includes(quality), plan)
          const ctx = new OffscreenCanvas(width, height).getContext('2d', { willReadFrequently: true })
          ctx.globalCompositeOperation = 'copy'
          for (let i = 0; i < length; i++) {
            const view = lab.shot((first + i) / 30, edited, cinematic, followCamera, true)
            ctx.drawImage(view, 0, 0)
            // Canvas returns straight alpha, including partially covered hair pixels.
            const body = ctx.getImageData(0, 0, width, height).data
            const r = await fetch(path, {
              method: 'POST',
              headers: { 'X-Frame': String(i) },
              body: new Blob([body]),
            })
            if (!r.ok) throw Error('Failed to transfer alpha frame ' + i)
          }
        },
        { ...params, path: frames.path },
      )
      .then(() => {
        if (received !== length) throw Error('Incomplete alpha segment')
        child.stdin.end()
      })
    await Promise.race([Promise.all([drawing, done]), failure])
  } finally {
    delete frames.receive
    if (child.exitCode === null) child.kill()
  }
}
