import { networkInterfaces } from 'node:os'
import { BlockList, isIPv4 } from 'node:net'
import { createServer } from 'node:http'
import { randomBytes, createHash } from 'node:crypto'
import { join, resolve, extname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { readFile, writeFile, stat, mkdir, rm, open, rename, readdir } from 'node:fs/promises'
import { createReadStream } from 'node:fs'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { DatabaseSync } from 'node:sqlite'
import { shots, catalogue, jpeg } from './scenes.mjs'
import { spec, clientSpec } from './spec.mjs'
import { guide, markdown } from './guide.mjs'
import { liveRoute } from './live-routes.mjs'
import { meetRoute } from './meet-routes.mjs'
import { meetController } from './meet.mjs'
import { chat } from './chat.mjs'
import { cloudManager } from './cloud.mjs'
import { recordingCopy } from './routing.mjs'
import { queue } from './queue.mjs'
import { apiCapabilities as capabilities } from './video-policy.mjs'
import { check, keys } from './options.mjs'
import { productionCapabilities, mediaAsset } from './production.mjs'

const root = fileURLToPath(new URL('../../', import.meta.url))
const mime = {
  '.json': 'application/json',
  '.txt': 'text/plain',
  '.mp4': 'video/mp4',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm',
  '.m4a': 'audio/mp4',
  '.wav': 'audio/wav',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.html': 'text/html',
  '.srt': 'text/plain',
  '.vtt': 'text/vtt',
  '.zip': 'application/zip',
}

const mediaTypes = {
  'video/mp4': 'mp4',
  'video/quicktime': 'mov',
  'video/webm': 'webm',
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'audio/mpeg': 'mp3',
  'audio/wav': 'wav',
  'audio/x-wav': 'wav',
  'audio/mp4': 'm4a',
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

export async function uploadMedia(req, home, limit = 256 * 1024 * 1024) {
  const mimeType = req.headers['content-type']?.split(';')[0]
  const ext = mediaTypes[mimeType]
  check(ext, 'Use MP4, MOV, WebM, JPEG, PNG, WebP, GIF, MP3, WAV or M4A', 415)
  const id = 'media_' + randomBytes(12).toString('hex')
  await mkdir(join(home, 'assets'), { recursive: true })
  const temp = join(home, 'assets', id + '.upload')
  const hash = createHash('sha256')
  let size = 0
  const handle = await open(temp, 'wx', 0o600)
  let uploadError
  try {
    for await (const chunk of req) {
      size += chunk.length
      check(size <= limit, 'Media file exceeds 256 MiB', 413)
      hash.update(chunk)
      await handle.write(chunk)
    }
  } catch (error) {
    uploadError = error
  } finally {
    await handle.close()
  }
  if (uploadError) {
    await rm(temp, { force: true })
    throw uploadError
  }
  check(size > 0, 'Media file is empty')
  let metadata
  try {
    const run = promisify(execFile)
    const { stdout } = await run(
      'ffprobe',
      ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', temp],
      { maxBuffer: 4 << 20 },
    )
    const probed = JSON.parse(stdout)
    const video = probed.streams?.find((stream) => stream.codec_type === 'video')
    const audio = probed.streams?.find((stream) => stream.codec_type === 'audio')
    let kind = mimeType.startsWith('image/') ? 'image' : mimeType.startsWith('audio/') ? 'audio' : 'video'
    const formatName = String(probed.format?.format_name ?? '')
    if (kind === 'image' && !/(png_pipe|jpeg_pipe|webp_pipe|gif|image2)/.test(formatName))
      check(false, 'The image file is not a supported picture')
    if (kind === 'video' && /_pipe/.test(formatName))
      check(false, 'The video file does not contain a video container')
    if (kind === 'video' && !video) check(false, 'The video file has no picture stream')
    if (kind === 'audio' && !audio) check(false, 'The audio file has no sound stream')
    const durationValue = Number(probed.format?.duration)
    if (kind !== 'image')
      check(Number.isFinite(durationValue) && durationValue > 0, 'Media duration is missing')
    let name = 'upload.' + ext
    if (typeof req.headers['x-file-name'] === 'string') {
      try {
        name =
          decodeURIComponent(req.headers['x-file-name'])
            .replace(/[^\w .()-]/g, '_')
            .slice(0, 120) || name
      } catch {
        // Keep the generated name when the optional display name is malformed.
      }
    }
    metadata = {
      id,
      file: id + '.' + ext,
      name,
      kind,
      mime: mimeType,
      size,
      sha256: hash.digest('hex'),
      width: video?.width,
      height: video?.height,
      duration: kind === 'image' ? null : Math.round(durationValue * 1000) / 1000,
    }
    await rename(temp, join(home, 'assets', metadata.file))
    await writeFile(join(home, 'assets', id + '.json'), JSON.stringify(metadata, null, 2) + '\n')
  } catch (error) {
    await rm(temp, { force: true })
    if (error.status) throw error
    check(false, 'Cannot read media file')
  }
  return publicMedia(metadata)
}
function publicMedia(metadata) {
  const { file, ...safe } = metadata
  return { ...safe, url: '/v1/media/' + metadata.id + '/content' }
}
async function listMedia(home) {
  const names = await readdir(join(home, 'assets')).catch(() => [])
  const items = []
  for (const name of names)
    if (/^media_[a-f0-9]{24}\.json$/.test(name))
      items.push(publicMedia(JSON.parse(await readFile(join(home, 'assets', name), 'utf8'))))
  return items.sort((a, b) => a.id.localeCompare(b.id))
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

export async function start(home, port, address, cloud = null, livePort = null, meet = meetController()) {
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
        res.end(await markdown())
        return
      }
      if (read && path === '/v1/guide/openapi.json') return send(clientSpec)
      if (read && (path === '/v1/guide' || path.startsWith('/v1/guide/'))) {
        const page = guide(path.slice('/v1/guide/'.length) || undefined)
        check(page, 'Unknown guide topic. See /v1/guide for available topics.', 404)
        return send(page)
      }
      if (meetRoute(req.method, req.url)) {
        check(localAddress === '127.0.0.1', 'Meet requires the authenticated gateway or this Mac', 403)
        if (post) check(h['content-type']?.split(';')[0] === 'application/json', 'Send JSON', 415)
        const result = await meet.handle(req.method, path, post ? await json(req) : undefined, h['idempotency-key'])
        if (result.file) return await download(req, res, result.file, result.name)
        return send(result.data, result.status)
      }
      if (liveRoute(req.method, req.url)) {
        check(localAddress === '127.0.0.1', 'Live access requires the authenticated gateway or this Mac', 403)
        check(livePort, 'Live service disabled', 503)
        if (post) check(h['content-type']?.split(';')[0] === 'application/json', 'Send JSON', 415)
        const payload = post ? await body(req, 16384) : undefined
        try {
          const reply = await fetch('http://127.0.0.1:' + livePort + path, {
            method: req.method, body: payload, headers: { 'Content-Type': 'application/json' },
            redirect: 'error', signal: AbortSignal.timeout(5000),
          })
          return send(await reply.json(), reply.status)
        } catch {
          return send({ error: 'Live service unavailable. Check live status before retrying.' }, 503)
        }
      }
      if (read && path === '/v1/cloud') return send(cloud?.current() ?? { status: 'offline' })
      if (post && ['/v1/cloud/enable', '/v1/cloud/start', '/v1/cloud/stop'].includes(path)) {
        check(localAddress === '127.0.0.1', 'Manage the GPU from the Mac dashboard', 403)
        check(cloud, 'GPU management disabled', 503)
        check(h['content-type']?.split(';')[0] === 'application/json', 'Send JSON', 415)
        const data = await json(req)
        if (path === '/v1/cloud/enable') {
          check(req.url === path, 'Query parameters are not supported')
          keys(data, ['minutes', 'dryRun'])
          check(data.minutes === 30, 'Send {"minutes":30} to enable one paid RunPod session')
          // A misspelled or non-boolean test flag must never fall through to billing.
          if (Object.hasOwn(data, 'dryRun')) {
            check(data.dryRun === true, 'Use dryRun: true to check access without starting RunPod')
            const capacity = await cloud.checkCapacity()
            return send({ dryRun: true, minutes: 30, status: cloud.current().status, capacity })
          }
          return send(cloud.start(0.5, false), 202)
        }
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
        if (path === '/v1/capabilities') return send({ ...capabilities, production: productionCapabilities })
        if (path === '/v1/openapi.json') return send(spec)
        if (path === '/v1/presets') return send(capabilities.presets)
        if (path === '/v1/avatars') return send(capabilities.portrait)
        if (path === '/v1/voices') return send(capabilities.voice)
        if (path === '/v1/media') return send(await listMedia(home))
        if ((m = path.match(/^\/v1\/media\/(media_[a-f0-9]{24})(\/content)?$/))) {
          const item = mediaAsset(home, m[1])
          check(item, 'Media asset unavailable', 404)
          if (!m[2]) return send(publicMedia(item))
          return await download(req, res, join(home, 'assets', item.file), item.file)
        }
        if (path === '/v1/productions') return send(q.list().jobs.filter((job) => job.kind === 'production'))
        if ((m = path.match(/^\/v1\/productions\/([\w-]+)(\/input)?$/))) {
          const job = q.get(m[1])
          check(job.job.kind === 'production', 'Unknown production', 404)
          return send(m[2] ? job.input : q.view(job))
        }
        if ((m = path.match(/^\/v1\/generations\/([\w-]+)\/recording-copy$/))) {
          const source = q.get(m[1])
          check(source.status === 'completed' && source.result.files.audio, 'No saved narration')
          return send(recordingCopy(source))
        }
        if ((m = path.match(/^\/v1\/generations\/([\w-]+)(\/input)?$/))) {
          const j = q.get(m[1])
          return send(m[2] ? j.input : q.view(j))
        }
        if ((m = path.match(/^\/v1\/files\/([\w-]+)\/([\w.-]+)$/))) {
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
        if (path === '/v1/media') return send(await uploadMedia(req, home), 201)
        const data = await json(req)
        if (path === '/v1/generations') return send(q.view(q.submit([data], idem)[0]), 202)
        if (path === '/v1/productions') return send(q.view(q.submitProduction(data, idem)), 202)
        if ((m = path.match(/^\/v1\/productions\/([\w-]+)\/sections\/([a-z][a-z0-9_-]*)\/regenerate$/)))
          return send(q.view(q.regenerateProduction(m[1], m[2], data, idem)), 202)
        if ((m = path.match(/^\/v1\/productions\/([\w-]+)\/(cancel|retry|pause|resume|promote)$/))) {
          const job = q.get(m[1])
          check(job.job.kind === 'production', 'Unknown production', 404)
          keys(data, [])
          return send(q.view(q.action(job, m[2])))
        }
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
      meet.close()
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
  const service = await start(home, port, address.trim(), cloudManager(), 8794)
  console.log('Fewzen generation studio · ' + service.url)
  if (service.lanUrl) console.log('LAN access without authentication · ' + service.lanUrl)
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => service.close())
}
