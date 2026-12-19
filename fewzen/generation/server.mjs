import { networkInterfaces } from 'node:os'
import { BlockList, isIPv4 } from 'node:net'
import { createServer } from 'node:http'
import { randomBytes } from 'node:crypto'
import { join, resolve, extname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { readFile, writeFile, stat, mkdir, rm } from 'node:fs/promises'
import { createReadStream } from 'node:fs'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { DatabaseSync } from 'node:sqlite'
import { shots, catalogue, jpeg } from './scenes.mjs'
import { spec } from './spec.mjs'
import { chat } from './chat.mjs'
import { cloudManager } from './cloud.mjs'
import { recordingCopy } from './routing.mjs'
import { queue } from './queue.mjs'
import { apiCapabilities as capabilities } from './video-policy.mjs'
import { check, keys } from './options.mjs'

const root = fileURLToPath(new URL('../../', import.meta.url))
const mime = {
  '.json': 'application/json',
  '.txt': 'text/plain',
  '.mp4': 'video/mp4',
  '.mov': 'video/quicktime',
  '.m4a': 'audio/mp4',
  '.wav': 'audio/wav',
  '.jpg': 'image/jpeg',
  '.html': 'text/html',
  '.srt': 'text/plain',
  '.vtt': 'text/vtt',
  '.zip': 'application/zip',
}

async function body(req, limit = 512 * 1024) {
  const chunks = []
  let length = 0
  for await (const chunk of req) {
    length += chunk.length
    check(length <= limit, 'Request too large', 413)
    chunks.push(chunk)
  }
  return Buffer.concat(chunks)
}
async function json(req) {
  const raw = await body(req)
  if (!raw.length) return {}
  check(req.headers['content-type']?.split(';')[0] === 'application/json', 'Use application/json', 415)
  try {
    return JSON.parse(raw)
  } catch {
    check(false, 'Invalid JSON', 400)
  }
}
async function download(req, res, file, name) {
  const { size } = await stat(file)
  const headers = {
    'Content-Type': mime[extname(name)],
    'Accept-Ranges': 'bytes',
    'Content-Disposition':
      (name.endsWith('.zip') || name.endsWith('.mov') ? 'attachment' : 'inline') +
      '; filename="' +
      name +
      '"',
  }
  let start = 0,
    end = size - 1
  const range = req.headers.range
  if (range) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(range)
    if (match) {
      start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]))
      if (match[1] && match[2]) end = Math.min(end, Number(match[2]))
    }
    if (!match || start > end) {
      res.writeHead(416, { 'Content-Range': 'bytes */' + size })
      return res.end()
    }
    headers['Content-Range'] = 'bytes ' + start + '-' + end + '/' + size
  }
  res.writeHead(range ? 206 : 200, { ...headers, 'Content-Length': end - start + 1 })
  if (req.method === 'HEAD') return res.end()
  const stream = createReadStream(file, { start, end })
  res.on('close', () => stream.destroy())
  stream.on('error', () => res.destroy())
  stream.pipe(res)
}
async function asset(req, home) {
  const format = { 'image/jpeg': 'jpeg', 'image/png': 'png' }[req.headers['content-type']]
  check(typeof format === 'string', 'Use image/jpeg or image/png', 415)
  const id = 'room_' + randomBytes(12).toString('hex')
  const tmp = join(home, 'assets', id + '.upload')
  try {
    await writeFile(tmp, await body(req, 10 * 1024 * 1024))
    const run = promisify(execFile)
    const { stdout } = await run('sips', ['-g', 'format', '-g', 'pixelWidth', '-g', 'pixelHeight', tmp])
    const dims = [...stdout.matchAll(/pixel(?:Width|Height): (\d+)/g)].map((m) => Number(m[1]))
    check(
      stdout.includes('format: ' + format) && dims.length === 2 && dims.every((n) => n > 0 && n <= 8192),
      'Invalid image or dimension over 8192',
    )
    await run('sips', ['-s', 'format', 'jpeg', '-Z', '3840', tmp, '--out', join(home, 'assets', id + '.jpg')])
    return { id }
  } catch (e) {
    if (e.status) throw e
    check(false, 'Cannot read room image')
  } finally {
    await rm(tmp, { force: true })
  }
}
export function subnet(address, prefix) {
  check(
    isIPv4(address) && /^(10\.|192\.168\.|172\.(1[6-9]|2[0-9]|3[01])\.)/.test(address),
    'Choose a private IPv4 address',
  )
  check(Number.isInteger(prefix) && prefix >= 8 && prefix <= 32, 'Invalid network prefix')
  const clients = new BlockList()
  clients.addSubnet(address, Math.max(prefix, 24))
  return clients
}

export async function start(home, port, address, cloud = null) {
  process.umask(0o077)
  await mkdir(join(home, 'assets'), { recursive: true })
  let clients
  if (address) {
    const nic = Object.values(networkInterfaces())
      .flat()
      .find((iface) => !iface.internal && iface.address === address)
    if (nic?.cidr) clients = subnet(address, Number(nic.cidr.split('/')[1]))
    else console.warn('LAN address unavailable. Serving on loopback only.')
  }
  let q
  const streams = new Set()
  const handle = async (req, res) => {
    const { localAddress, localPort, remoteAddress } = req.socket
    const host = localAddress + ':' + localPort
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Referrer-Policy', 'same-origin')
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
    )
    const send = (data, status = 200) => {
      res.writeHead(status, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(data))
    }
    try {
      const h = req.headers,
        post = req.method === 'POST',
        read = ['GET', 'HEAD'].includes(req.method)
      check(
        localAddress === '127.0.0.1' ? remoteAddress === '127.0.0.1' : clients?.check(remoteAddress),
        'Local network only',
        403,
      )
      check(h.host === host && (!h.origin || h.origin === 'http://' + host), 'Use the local dashboard', 403)
      const path = new URL(req.url, 'http://' + host).pathname
      if ((req.method === 'GET' && path === '/v1/models') || (post && path === '/v1/chat/completions'))
        return await chat(req, res, path, body)
      if (read && path === '/v1/scenes') return send(catalogue())
      if (read && path.startsWith('/v1/scenes/')) {
        const shot = shots.find((s) => path === '/v1/scenes/' + s.key + '.jpg')
        check(shot && catalogue().some((s) => s.key === shot.key && s.available), 'Shot unavailable', 404)
        res.setHeader('Content-Type', 'image/jpeg')
        res.setHeader('Cache-Control', 'private, max-age=300')
        res.end(await jpeg(shot, true))
        return
      }
      if (read && path === '/') {
        res.setHeader('Content-Type', 'text/html; charset=utf-8')
        res.end(await readFile(new URL('./index.html', import.meta.url)))
        return
      }
      if (read && (path === '/llms.txt' || path === '/v1/guide.md')) {
        res.setHeader('Content-Type', 'text/plain; charset=utf-8')
        res.end(await readFile(new URL('./AI-GUIDE.md', import.meta.url)))
        return
      }
      if (read && path === '/v1/cloud') return send(cloud?.current() ?? { status: 'offline' })
      if (post && ['/v1/cloud/start', '/v1/cloud/stop'].includes(path)) {
        check(localAddress === '127.0.0.1', 'Manage the GPU from the Mac dashboard', 403)
        check(cloud, 'GPU management disabled', 503)
        check(h['content-type']?.split(';')[0] === 'application/json', 'Send JSON', 415)
        const data = await json(req)
        keys(data, path.endsWith('/start') ? ['hours', 'keepWarm'] : [])
        check(data.keepWarm === undefined || typeof data.keepWarm === 'boolean', 'Use a boolean keepWarm')
        if (path.endsWith('/stop'))
          check(!q.cloudRunning(), 'Wait for cloud jobs to finish or cancel them first', 409)
        return send(path.endsWith('/start') ? cloud.start(data.hours, data.keepWarm) : cloud.stop(), 202)
      }
      const idem = h['idempotency-key']
      let m
      if (read) {
        if (path === '/v1/events' && req.method === 'GET') {
          res.writeHead(200, { 'Content-Type': 'text/event-stream', Connection: 'keep-alive' })
          streams.add(res)
          let last = ''
          function push() {
            if (res.writableNeedDrain) return
            const snapshot = JSON.stringify(q.list())
            res.write(snapshot === last ? ': heartbeat\n\n' : 'data: ' + snapshot + '\n\n')
            last = snapshot
          }
          push()
          const timer = setInterval(push, 1500)
          res.once('close', () => {
            clearInterval(timer)
            streams.delete(res)
          })
          return
        }
        if (path === '/v1/health') return send({ ready: true, running: q.list().running })
        if (path === '/v1/queue' || path === '/v1/generations') return send(q.list())
        if (path === '/v1/capabilities') return send(capabilities)
        if (path === '/v1/openapi.json') return send(spec)
        if (path === '/v1/presets') return send(capabilities.presets)
        if (path === '/v1/avatars') return send(capabilities.portrait)
        if (path === '/v1/voices') return send(capabilities.voice)
        if ((m = path.match(/^\/v1\/generations\/([\w-]+)\/recording-copy$/))) {
          const source = q.get(m[1])
          check(source.status === 'completed' && source.result.files.audio, 'No saved narration')
          return send(recordingCopy(source))
        }
        if ((m = path.match(/^\/v1\/generations\/([\w-]+)(\/input)?$/))) {
          const j = q.get(m[1])
          return send(m[2] ? j.input : q.view(j))
        }
        if ((m = path.match(/^\/v1\/files\/([\w-]+)\/([\w.]+)$/))) {
          const j = q.get(m[1]),
            name = m[2]
          check(
            j.status === 'completed' && Object.values(j.result.files).includes(name),
            'File unavailable',
            404,
          )
          return await download(req, res, join(q.dir(j.id), name), name)
        }
      }
      if (post) {
        if (path === '/v1/assets') return send(await asset(req, home), 201)
        const data = await json(req)
        if (path === '/v1/generations') return send(q.view(q.submit([data], idem)[0]), 202)
        if (path === '/v1/batches') {
          keys(data, ['jobs'])
          return send({ jobs: q.submit(data.jobs, idem).map((j) => q.view(j)) }, 202)
        }
        if (path === '/v1/queue/pause' || path === '/v1/queue/resume')
          return send(q.pause(path.endsWith('pause')))
        if (
          (m = path.match(/^\/v1\/generations\/([\w-]+)\/(cancel|retry|pause|resume|promote|regenerate)$/))
        ) {
          const j = q.get(m[1])
          if (m[2] === 'regenerate') {
            check(data && typeof data === 'object' && !Array.isArray(data), 'Use a JSON object')
            const reuse =
              data.recordingFrom === j.id ||
              ((data.worker === 'runpod' || data.videoWorker === 'runpod') &&
                !j.job.worker &&
                j.status === 'completed' &&
                j.result?.files?.audio &&
                data.voiceWorker !== 'runpod' &&
                !['text', 'brief', 'lines', 'voice'].some((k) => k in data))
            const input = reuse ? recordingCopy(j) : { ...j.input }
            if (reuse && data.camera) delete input.output
            delete input.scheduledAt
            if (['text', 'brief', 'lines'].some((k) => Object.hasOwn(data, k)))
              for (const k of ['text', 'brief', 'lines', 'recordingFrom']) delete input[k]
            return send(q.view(q.submit([{ ...input, ...data }], idem, j)[0]), 202)
          }
          return send(q.action(j, m[2]))
        }
      }
      send({ error: 'Unknown route' }, 404)
    } catch (e) {
      if (!e.status) console.error(e.message)
      if (!res.headersSent) send({ error: e.status ? e.message : 'Local service error' }, e.status ?? 500)
      else res.destroy()
    }
  }
  const server = createServer(handle)
  const lan = clients && createServer(handle)
  const lock = new DatabaseSync(join(home, 'worker.lock'))
  try {
    lock.exec('BEGIN EXCLUSIVE')
    await new Promise((ok, fail) => server.once('error', fail).listen(port, '127.0.0.1', ok))
    if (lan)
      await new Promise((ok, fail) => lan.once('error', fail).listen(server.address().port, address, ok))
    q = queue(home, { cloud })
  } catch (e) {
    lock.close()
    server.close()
    lan?.close()
    throw e
  }
  return {
    url: 'http://127.0.0.1:' + server.address().port,
    lanUrl: lan && 'http://' + address + ':' + server.address().port,
    close() {
      for (const res of streams) res.end()
      server.close()
      lan?.close()
      q.close(() => lock.close())
    },
  }
}
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.chdir(root)
  const port = Number(process.env.FEWZEN_GENERATION_PORT ?? 8791)
  const home = resolve('.fewzen-avatar/generation')
  const address =
    process.env.FEWZEN_GENERATION_LAN ??
    (await readFile(join(home, 'lan-address'), 'utf8').catch((e) => {
      if (e.code !== 'ENOENT') throw e
      return ''
    }))
  const service = await start(home, port, address.trim(), cloudManager())
  console.log('Fewzen generation studio · ' + service.url)
  if (service.lanUrl) console.log('LAN access without authentication · ' + service.lanUrl)
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => service.close())
}
