// The live voice worker has its own lifetime. Never reuse the rendering queue's credentials.
import { spawn } from 'node:child_process'
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, rmSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { once } from 'node:events'
import { check } from '../generation/options.mjs'

const root = fileURLToPath(new URL('../../', import.meta.url))
const dir = join(root, '.fewzen-avatar/live-voice')
const state = join(dir, 'state.json')
function session() {
  if (!existsSync(state)) return
  const s = JSON.parse(readFileSync(state, 'utf8'))
  check(/^[a-z0-9]+$/.test(s.id) && /^[0-9a-f]{64}$/.test(s.pass) && Number.isFinite(Date.parse(s.stopAt)),
    'Invalid live worker configuration', 503)
  return s
}

function remote(s, path, options) {
  return fetch('https://' + s.id + '-8080.proxy.runpod.net/' + path, {
    redirect: 'error', ...options,
    headers: { Authorization: 'Bearer ' + s.pass, 'Content-Type': 'application/json' },
  })
}

export function liveCloud() {
  let operation, failure, online, idle = Date.now(), active = 0
  function status() {
    const s = session()
    const stopAt = s && Date.parse(s.stopAt)
    const status = operation ?? (failure ? 'error' : !s ? 'offline' : stopAt <= Date.now() ? 'expired'
      : online === s.id ? 'online' : 'connecting')
    return { status, stopAt: stopAt > Date.now() ? stopAt : undefined, rateLimit: 0.89, busy: !!active }
  }
  function command(start) {
    check(!operation && !active, 'Live GPU is busy', 409)
    const s = session()
    if (start) check(!s || Date.parse(s.stopAt) <= Date.now(), 'A live GPU is already allocated', 409)
    else check(s, 'No live GPU', 409)
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    const fd = openSync(join(dir, 'deployment.log'), 'a', 0o600)
    let child
    try {
      child = spawn(process.execPath, start ? ['fewzen/runpod/launch.mjs', '0.5', '--live-voice']
        : ['fewzen/runpod/control.mjs', 'terminate'], {
        cwd: root, env: { ...process.env, FEWZEN_MING_LIVE: '1' }, stdio: ['ignore', fd, fd],
      })
    } finally {
      closeSync(fd)
    }
    operation = start ? 'starting' : 'stopping'
    online = failure = undefined
    child.once('error', () => { failure = true })
    child.once('close', code => {
      operation = undefined
      if (code !== 0) failure = true
      else if (!start) rmSync(state, { force: true })
      else void probe()
    })
    return status()
  }
  async function probe() {
    try {
      const s = session()
      if (!s || operation || failure || Date.parse(s.stopAt) <= Date.now()) return
      if (!active && online && Date.now() - idle >= 300000) return command(false)
      const res = await remote(s, 'ready', { signal: AbortSignal.timeout(4000) })
      if (operation || session()?.id !== s.id) return
      if (res.ok && !online) idle = Date.now()
      online = res.ok ? s.id : undefined
    } catch { online = undefined }
  }
  const timer = setInterval(probe, 8000)
  timer.unref()
  async function speak(text, res) {
    const s = session()
    check(s && status().status === 'online', 'Live Ming GPU is offline', 503)
    check(!active, 'Live Ming GPU is busy', 409)
    const controller = new AbortController()
    res.once('close', () => controller.abort())
    active++
    try {
      const reply = await remote(s, 'speak', {
        method: 'POST', body: JSON.stringify({ text }),
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(45000)]),
      })
      check(reply.ok && reply.headers.get('content-type')?.startsWith('application/x-ndjson'),
        'Ming Tuned speech unavailable', reply.status === 409 ? 409 : 502)
      res.writeHead(200, { 'Content-Type': 'application/x-ndjson' })
      for await (const chunk of reply.body) {
        if (res.destroyed) break
        if (!res.write(chunk)) await once(res, 'drain', { signal: controller.signal })
      }
      res.end()
    } catch {
      if (res.headersSent) res.destroy()
      else check(false, 'Live speech connection failed', 502)
    } finally {
      active--
      idle = Date.now()
    }
  }
  return { status, probe, start: () => command(true), stop: () => command(false),
    touch: () => { idle = Date.now() }, speak, close: () => clearInterval(timer) }
}
