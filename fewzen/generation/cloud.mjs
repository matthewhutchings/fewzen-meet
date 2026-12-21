// Only the Mac talks to the authenticated pod. Never expose the launcher or provider key in queue JSON.
import { readFileSync, existsSync, unlinkSync, openSync, closeSync, mkdirSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { checkCapacity, rateLimit } from '../runpod/provider.mjs'

const root = fileURLToPath(new URL('../../', import.meta.url))
const dir = join(root, '.fewzen-avatar/cloud-queue')
const state = join(dir, 'state.json')
export function session() {
  if (!existsSync(state)) return null
  const s = JSON.parse(readFileSync(state, 'utf8'))
  if (!/^[a-z0-9]+$/.test(s.id) || !/^[a-f0-9]{64}$/.test(s.pass) || !Number.isFinite(Date.parse(s.stopAt)))
    throw Error('Invalid worker configuration')
  return s
}
export function client(s, send = fetch) {
  return async (path = '', method = 'GET', data, timeout = 15000) => {
    const response = await send('https://' + s.id + '-8080.proxy.runpod.net/jobs' + path, {
      method,
      redirect: 'error',
      signal: AbortSignal.timeout(timeout),
      headers: { Authorization: 'Bearer ' + s.pass, 'Content-Type': 'application/json' },
      body: data === undefined ? undefined : JSON.stringify(data),
    })
    if (!response.ok)
      throw Object.assign(Error('RunPod HTTP ' + response.status), { status: response.status })
    return response
  }
}
export function cloudManager() {
  let op = null,
    status = 'offline',
    detail = '',
    until = 0,
    lastUse = Date.now(),
    polling = false,
    available = {}
  const current = () => ({ status, detail, stopAt: until || undefined, rateLimit, ...available })
  function command(start, hours, keepWarm = false) {
    if (op) throw Object.assign(Error('Cloud operation in progress'), { status: 409 })
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    const log = openSync(join(dir, 'deployment.log'), 'a', 0o600)
    try {
      op = spawn(
        process.execPath,
        start
          ? ['fewzen/runpod/launch.mjs', String(hours), '--queue', ...(keepWarm ? ['--keep-warm'] : [])]
          : ['fewzen/runpod/control.mjs', 'terminate'],
        {
          cwd: root,
          detached: true,
          stdio: start ? ['ignore', log, log, 'ipc'] : ['ignore', log, log],
          env: { ...process.env, FEWZEN_BATCH_POD: '1' },
        },
      )
    } finally {
      closeSync(log)
    }
    status = start ? 'starting' : 'stopping'
    if (start) until = 0
    detail = ''
    available = {}
    lastUse = Date.now()
    op.once('message', message => {
      if (typeof message?.detail === 'string') detail = message.detail
    })
    op.on('error', () => {
      detail = 'Failed to run GPU manager'
    })
    op.once('close', (code) => {
      op = null
      if (code === 0 && !start) {
        try {
          unlinkSync(state)
        } catch {}
        until = 0
        status = 'offline'
      } else if (code !== 0) {
        status = 'error'
        if (!existsSync(state)) until = 0
        detail ||= start
          ? 'GPU setup interrupted. Check RunPod and the deployment log before retrying.'
          : 'Could not confirm shutdown. Check RunPod for active charges.'
      } else {
        lastUse = Date.now()
        status = 'connecting'
        void poll()
      }
    })
    op.unref()
    return current()
  }
  async function poll() {
    if (polling || (op && status !== 'starting')) return
    polling = true
    try {
      const s = session()
      // Allocation starts the clock while the launcher is still installing models.
      if (op) {
        if (s && Date.parse(s.stopAt) > Date.now()) until = Date.parse(s.stopAt)
        return
      }
      if (!s) {
        if (!detail) status = 'offline'
        return
      }
      until = Date.parse(s.stopAt)
      if (until <= Date.now()) {
        status = 'expired'
        return
      }
      const data = await (await client(s)('', 'GET', undefined, 6000)).json()
      if (op) return
      if (!Array.isArray(data.jobs)) throw Error()
      if (status !== 'online') lastUse = Date.now()
      status = 'online'
      detail = ''
      available = {
        keepWarm: s.keepWarm === true,
        pcm16: !!data.pcm16,
        scenePortrait: !!data.scenePortrait,
        wide: !!data.wide,
        studio: !!data.studio,
        busy: data.busy || data.live,
      }
      if (available.busy) lastUse = Date.now()
    } catch {
      if (!op && !detail) status = 'connecting'
    } finally {
      polling = false
    }
  }
  void poll()
  const timer = setInterval(poll, 8000)
  timer.unref()
  return {
    current,
    checkCapacity,
    close: () => clearInterval(timer),
    ready(job) {
      return (
        status === 'online' &&
        !available.busy &&
        (!job.scene || available.scenePortrait) &&
        (job.voiceWorker !== 'local' || available.pcm16) &&
        (job.profile === 'classic' || available[job.profile]) &&
        until > Date.now() + 30000
      )
    },
    touch(active) {
      if (active) lastUse = Date.now()
      if (
        !active &&
        status === 'online' &&
        !op &&
        !available.busy &&
        !available.keepWarm &&
        Date.now() - lastUse >= 300000
      )
        command(false)
    },
    start(hours = 0.5, keepWarm = false) {
      if (![0.5, 1, 2].includes(hours))
        throw Object.assign(Error('Choose 0.5, 1 or 2 hours'), { status: 422 })
      const existing = !op && session()
      if (op || (existing && Date.parse(existing.stopAt) > Date.now()))
        throw Object.assign(Error('A queue GPU is already allocated or starting'), { status: 409 })
      return command(true, hours, keepWarm)
    },
    stop() {
      if (!session() || available.busy) throw Object.assign(Error('No idle GPU to stop'), { status: 409 })
      return command(false)
    },
  }
}
