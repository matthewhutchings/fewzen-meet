import { chmod, mkdir, writeFile, appendFile, readFile, readdir, stat, rename } from 'node:fs/promises'
import { createReadStream } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const run = promisify(execFile)
const root = fileURLToPath(new URL('../../.fewzen-avatar/', import.meta.url))
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/
const files = {
  'session.json': 'application/json',
  'events.jsonl': 'application/x-ndjson',
  'transcript.json': 'application/json',
  'transcript.txt': 'text/plain; charset=utf-8',
  'replay.webm': 'video/webm',
  'source.webm': 'video/webm',
}
const options = { mode: 0o600 }
const read = async (dir) => JSON.parse(await readFile(join(dir, 'session.json'), 'utf8'))
async function save(dir, meta) {
  const temp = join(dir, 'meta.tmp')
  await writeFile(temp, JSON.stringify(meta), options)
  await rename(temp, join(dir, 'session.json'))
}

export function scrub(value, depth = 0) {
  if (depth > 10) return '[depth limit]'
  if (typeof value === 'string')
    return value
      .slice(0, 24000)
      .replace(/\b(?:sk-[\w-]{12,}|Bearer\s+\S+|[\w-]{12,}\.[\w-]{12,}\.[\w-]{12,})/gi, '[private]')
      .replace(/([?&](?:token|key|signature|secret)=)[^&\s]+/gi, '$1[private]')
  if (Array.isArray(value)) return value.slice(0, 300).map((v) => scrub(v, depth + 1))
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [
        k,
        /password|authorization|api.?key|secret|access.?token|refresh.?token|^token$|inviteUrl|sdp|cookie|base64/i.test(
          k,
        )
          ? '[private]'
          : scrub(v, depth + 1),
      ]),
    )
  return value
}
async function processRecording(dir, meta) {
  const source = join(dir, 'source.webm')
  const env = { HOME: process.env.HOME, PATH: process.env.PATH, HF_HUB_OFFLINE: '1' }
  if (!(await stat(source).catch(() => null))?.size) {
    meta.state = 'No media'
    await save(dir, meta)
    return
  }
  try {
    await run(
      'ffmpeg',
      [
        '-nostdin',
        '-v',
        'error',
        '-y',
        '-i',
        source,
        '-map',
        '0:v:0',
        '-map',
        '0:a:0',
        '-c:v',
        'copy',
        '-ac',
        '1',
        '-c:a',
        'libopus',
        join(dir, 'temp.webm'),
      ],
      { env },
    )
    await chmod(join(dir, 'temp.webm'), 0o600)
    await rename(join(dir, 'temp.webm'), join(dir, 'replay.webm'))
    meta.replay = true
    meta.state = 'Transcribing'
    await save(dir, meta)
    await run(
      join(root, 'env/bin/python'),
      [fileURLToPath(new URL('./transcribe.py', import.meta.url)), dir],
      { env },
    )
    meta.transcript = true
    meta.state = meta.incomplete ? 'Partial' : 'Saved'
  } catch {
    meta.state = meta.replay ? 'Transcription failed' : 'Incomplete recording'
  }
  await save(dir, meta)
}
export function history(base = join(root, 'live-history'), processMedia = processRecording) {
  const active = new Map()
  let queue = Promise.resolve()
  function schedule(dir, meta) {
    queue = queue.then(() => processMedia(dir, meta)).catch(() => console.error('Session processing failed'))
  }
  // If the browser disappeared, keep every complete chunk that arrived.
  setInterval(async () => {
    for (const [id, entry] of active) {
      if (entry.busy || Date.now() - entry.updated < 180000) continue
      active.delete(id)
      const { dir, meta, updated } = entry
      Object.assign(meta, {
        incomplete: true,
        state: 'Processing',
        durationMs: updated - meta.started,
        outcome: 'Browser interrupted',
      })
      try {
        await save(dir, meta)
        schedule(dir, meta)
      } catch {
        console.error('Partial session could not be finalized')
      }
    }
  }, 60000).unref()
  let ready
  async function initialize() {
    await mkdir(base, { recursive: true, mode: 0o700 })
    for (const id of await readdir(base)) {
      if (!uuid.test(id)) continue
      const dir = join(base, id),
        meta = await read(dir).catch(() => null)
      if (!meta) continue
      if (meta.state === 'Recording') {
        meta.incomplete = true
        meta.state = 'Processing'
        await save(dir, meta)
      }
      if (['Processing', 'Transcribing'].includes(meta.state)) schedule(dir, meta)
    }
  }
  return async (req, res, path, host) => {
    if (!path.startsWith('/history/')) return false
    const send = (code, data) => {
      res.writeHead(code, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(data))
      return true
    }
    await (ready ??= initialize())
    if (req.method === 'GET' && path === '/history/list') {
      const rows = await Promise.all(
        (await readdir(base))
          .filter((id) => uuid.test(id))
          .map((id) => read(join(base, id)).catch(() => null)),
      )
      return send(
        200,
        rows.filter(Boolean).sort((a, b) => b.started - a.started),
      )
    }
    const [, , id, op] = path.split('/')
    if (req.method === 'GET' && uuid.test(id) && Object.hasOwn(files, op)) {
      const file = join(base, id, op),
        { size } = await stat(file)
      const range = req.headers.range?.match(/^bytes=(\d+)-(\d*)$/)
      const start = range ? Number(range[1]) : 0,
        end = range?.[2] ? Math.min(size - 1, Number(range[2])) : size - 1
      if (range && (start > end || start >= size)) return send(416, {})
      res.writeHead(range ? 206 : 200, {
        'Content-Type': files[op],
        'Accept-Ranges': 'bytes',
        'Content-Length': Math.max(0, end - start + 1),
        'X-Content-Type-Options': 'nosniff',
        ...(range ? { 'Content-Range': `bytes ${start}-${end}/${size}` } : {}),
      })
      if (!size) {
        res.end()
        return true
      }
      const fileStream = createReadStream(file, { start, end })
      fileStream.on('error', () => res.destroy())
      res.on('close', () => fileStream.destroy())
      fileStream.pipe(res)
      return true
    }
    if (req.method !== 'POST' || req.headers.origin !== 'http://' + host) return send(403, {})
    const media = op === 'media'
    const chunks = []
    let bytes = 0
    for await (const chunk of req) {
      bytes += chunk.length
      if (bytes > (media ? 16777216 : 1048576)) return send(413, {})
      chunks.push(chunk)
    }
    const body = Buffer.concat(chunks)
    const data = media ? null : JSON.parse(body.toString())
    if (path === '/history/start') {
      const id = randomUUID(),
        dir = join(base, id)
      const meta = {
        id,
        started: Date.now(),
        model: String(data.model).slice(0, 60),
        mcp: !!data.mcp,
        state: 'Recording',
      }
      await mkdir(dir, { mode: 0o700 })
      await save(dir, meta)
      await writeFile(join(dir, 'events.jsonl'), '', options)
      active.set(id, { meta, dir, next: 0, updated: Date.now() })
      return send(201, { id })
    }
    const entry = active.get(id)
    if (!entry) return send(404, {})
    entry.updated = Date.now()
    const { dir, meta } = entry
    if (media) {
      if (Number(req.headers['x-sequence']) !== entry.next || entry.busy) return send(409, {})
      entry.busy = true
      try {
        await appendFile(join(dir, 'source.webm'), body, options)
        entry.next++
      } finally {
        entry.busy = false
      }
    } else if (op === 'events' && Array.isArray(data)) {
      await appendFile(
        join(dir, 'events.jsonl'),
        data.map((e) => JSON.stringify(scrub(e)) + '\n').join(''),
        options,
      )
    } else if (op === 'finish') {
      if (entry.busy) return send(409, {})
      Object.assign(meta, {
        state: 'Processing',
        durationMs: Number(data.durationMs),
        incomplete: !!data.incomplete || data.chunks !== entry.next,
        outcome: scrub(data.outcome),
      })
      await save(dir, meta)
      active.delete(id)
      schedule(dir, meta)
    } else return send(400, {})
    return send(200, { ok: true })
  }
}
