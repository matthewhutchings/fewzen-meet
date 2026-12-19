import { speaker } from './stream.mjs'
import { createServer } from 'node:http'
import { createReadStream } from 'node:fs'
import { readdir, stat, readFile } from 'node:fs/promises'
import { join, extname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
const dir = fileURLToPath(new URL('.', import.meta.url))
const local = resolve(dir, '../../.fewzen-avatar')
const types = {
  '.html': 'text/html; charset=utf-8',
  '.mjs': 'text/javascript',
  '.js': 'text/javascript',
  '.json': 'application/json',
  '.mp4': 'video/mp4',
  '.bin': 'application/octet-stream',
  '.wav': 'audio/wav',
  '.png': 'image/png',
}
export async function start(port = 8792, frames = null, extension = null) {
  const speech = speaker(local)
  const files = new Map()
  for (const f of [
    'index.html',
    'lab.mjs',
    'portrait.mjs',
    'graphics.mjs',
    'oral.mjs',
    'hands.mjs',
    'skin.mjs',
    'muscles.mjs',
    'hair.mjs',
    'groom.mjs',
    'speech.mjs',
    'performance.mjs',
    'camera.mjs',
    'live.mjs',
    'visemes.mjs',
    ...['classifier', 'mfcc', 'parameters', 'processor', 'ringbuffer', 'training', 'vadgate'].map(
      (k) => 'headaudio/' + k + '.mjs',
    ),
    'headaudio/model-en-mixed.bin',
  ])
    files.set('/' + f, join(dir, f))
  files.set('/mesh.json', join(local, 'three-test/mesh.json'))
  const sources = join(dir, '../../morematthew')
  for (const file of await readdir(sources)) {
    const n = file.match(/-([1245])\.png$/)?.[1]
    if (n) files.set('/view' + n + '.png', join(sources, file))
  }
  // Only these calibrated portrait details are served, never the source directory.
  const details = {}
  for (const [key, name] of Object.entries({
    skin: 'face-macro.png',
    lids: 'closed-lids.png',
    rear: 'Centered rear view of tousled hair.png',
    earA: 'Photorealistic Close-Up of a Male Ear.png',
    earB: 'Photorealistic right ear close-up.png',
    quiff: 'Screenshot 2026-12-19 at 02.05.21.png',
    sweep: 'Screenshot 2026-12-19 at 02.05.30.png',
  })) {
    const file = join(sources, name)
    if (!(await stat(file).catch(() => null))?.isFile()) continue
    details[key] = '/detail-' + key + '.png'
    files.set(details[key], file)
  }
  files.set('/room.png', join(dir, '../avatar/study.png'))
  const three = join(dir, 'node_modules/three')
  for (const f of ['three.module.js', 'three.core.js']) files.set('/' + f, join(three, 'build', f))
  for (const f of ['utils/BufferGeometryUtils.js', 'exporters/GLTFExporter.js'])
    files.set('/' + f, join(three, 'examples/jsm', f))
  async function list() {
    const takes = []
    async function add(id, folder, video) {
      try {
        const { title, voice, performance } = JSON.parse(await readFile(join(folder, 'script.json')))
        if (voice !== 'matthew') return
        const names = ['timing.json', 'narration.wav']
        const neural = (await stat(join(folder, 'unitalker.json')).catch(() => null))?.isFile() ?? false
        if (neural) names.push('unitalker.json')
        if (video) names.push('presenter.mp4')
        for (const name of names) await stat(join(folder, name))
        for (const name of names) files.set('/takes/' + id + '/' + name, join(folder, name))
        takes.push({ id, title, video, performance, neural })
      } catch {}
    }
    for (const id of ['business-1HjKcF', 'business-NAmbuQ']) await add(id, join(local, 'films', id), true)
    await add('mouth-study', join(local, 'three-test/mouth-v2/new'), false)
    const jobs = join(local, 'generation/jobs')
    for (const id of await readdir(jobs).catch(() => [])) {
      if (!/^gen_[a-f0-9-]+$/.test(id)) continue
      try {
        const { files } = JSON.parse(await readFile(join(jobs, id, 'result.json')))
        if (files.audio) await add(id, join(jobs, id), files.presenter === 'presenter.mp4')
      } catch {}
    }
    return takes
  }
  const server = createServer(async (req, res) => {
    const host = '127.0.0.1:' + server.address().port
    if (req.headers.host !== host || (req.headers.origin && req.headers.origin !== 'http://' + host)) {
      res.writeHead(403)
      return res.end()
    }
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
    res.setHeader('X-Frame-Options', 'DENY')
    try {
      const path = new URL(req.url, 'http://' + host).pathname
      if (extension && (await extension(req, res, path, host))) return
      if (
        frames?.receive &&
        path === frames.path &&
        req.method === 'POST' &&
        req.headers.origin === 'http://' + host
      )
        return await frames.receive(req, res)
      if (path === '/speak/warm' && req.method === 'POST' && req.headers.origin === 'http://' + host) {
        speech.warm()
        res.writeHead(202)
        return res.end()
      }
      if (path === '/speak' && req.method === 'POST' && req.headers.origin === 'http://' + host)
        return await speech.speak(req, res)
      if (!['GET', 'HEAD'].includes(req.method)) {
        res.writeHead(405)
        return res.end()
      }
      if (path === '/favicon.ico') {
        res.writeHead(204)
        return res.end()
      }
      if (path === '/details') {
        res.setHeader('Content-Type', types['.json'])
        return res.end(JSON.stringify(details))
      }
      if (path === '/takes') {
        res.setHeader('Content-Type', types['.json'])
        return res.end(JSON.stringify(await list()))
      }
      const file = files.get(path === '/' ? '/index.html' : path)
      if (!file) {
        res.writeHead(404)
        return res.end()
      }
      const { size } = await stat(file)
      const r = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range || '')
      const start = r ? +r[1] : 0,
        end = r?.[2] ? Math.min(+r[2], size - 1) : size - 1
      if (start > end) {
        res.writeHead(416)
        return res.end()
      }
      if (r) res.setHeader('Content-Range', `bytes ${start}-${end}/${size}`)
      res.writeHead(r ? 206 : 200, {
        'Content-Length': end - start + 1,
        'Content-Type': types[extname(file)],
        'Accept-Ranges': 'bytes',
      })
      if (req.method === 'HEAD') return res.end()
      const stream = createReadStream(file, { start, end })
      stream.on('error', () => res.destroy())
      res.on('close', () => stream.destroy())
      stream.pipe(res)
    } catch {
      res.writeHead(404)
      res.end()
    }
  })
  server.on('close', speech.close)
  await new Promise((ok, no) => server.once('error', no).listen(port, '127.0.0.1', ok))
  console.log('Fewzen 3D · http://127.0.0.1:' + server.address().port)
  return server
}
if (process.argv[1] === fileURLToPath(import.meta.url)) await start()
