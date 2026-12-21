// Requires an already enabled live worker. Never starts or extends a paid session.
import { liveCloud } from './voice-cloud.mjs'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'

const lines = ['Yeah, I think so.', 'What did you have in mind?',
  'I was thinking we could try it on Friday.', 'Oh, right. Does half past two work for you?']
const cloud = liveCloud()
const server = createServer(async (req, res) => {
  try {
    await cloud.speak(lines[Number(req.url.slice(1))], res)
  } catch (err) {
    res.writeHead(err.status || 500)
    res.end()
  }
})
try {
  await cloud.probe()
  if (cloud.status().status !== 'online') throw Error('Live voice worker is not online')
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  for (const i of lines.keys()) {
    const start = performance.now()
    const r = await fetch('http://127.0.0.1:' + server.address().port + '/' + i)
    if (!r.ok) throw Error('Ming returned HTTP ' + r.status)
    let buf = '', first, decoded, previous = 0, delay = 0, done = false
    const raw = []
    for await (const chunk of r.body.pipeThrough(new TextDecoderStream())) {
      const rows = (buf + chunk).split('\n')
      buf = rows.pop()
      for (const row of rows) {
        const event = JSON.parse(row)
        if (event.error) throw Error(event.error)
        if (event.end) { done = true; continue }
        const ms = performance.now() - start
        first ??= ms
        decoded ??= event.elapsed
        delay = Math.max(delay, ms - first - previous * 1000)
        previous = event.seconds
        raw.push(Buffer.from(event.pcm, 'base64'))
      }
    }
    if (!done || !raw.length) throw Error('Truncated speech')
    console.log({ i, firstMs: Math.round(first), gpuFirstMs: Math.round(decoded * 1000), chunks: raw.length,
      bufferMs: Math.ceil(delay), totalMs: Math.round(performance.now() - start), duration: previous })
    if (process.argv[2]) await writeFile(join(process.argv[2], 'reply-' + i + '.f32'), Buffer.concat(raw), { mode: 0o600 })
  }
} finally {
  server.close()
  cloud.close()
}
