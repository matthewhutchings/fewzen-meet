import { fork, spawn } from 'node:child_process'
import { randomUUID, createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { checkChromePort } from '../bridge.mjs'
import { check, keys } from './options.mjs'
import { meetModes, meetCameras } from './meet-routes.mjs'

const root = fileURLToPath(new URL('../../', import.meta.url))
const folder = join(homedir(), 'Library', 'Application Support', 'Fewzen Meet Local')
const prefix = '/v1/meet/sessions/'
const validText = (value, limit) => typeof value === 'string' && value.trim() &&
  value.length <= limit && !/[\x00-\x1f\x7f-\x9f\u2028\u2029]/.test(value)
const digest = data => createHash('sha256').update(JSON.stringify(data)).digest('hex')

export function joinOptions(data) {
  keys(data, ['url', 'mode', 'camera', 'workspace', 'title', 'consent', 'dryRun'])
  check(typeof data.url === 'string' && /^(?:https:\/\/)?meet\.google\.com\/[a-z]{3}-[a-z]{4}-[a-z]{3}$/.test(data.url),
    'Use a standard Google Meet URL without query or fragment')
  const { mode = 'silent', camera = 'business', workspace, title } = data
  check(meetModes.includes(mode), 'Choose silent, manual or wake')
  check(meetCameras.includes(camera), 'Unknown camera')
  if (workspace !== undefined) check(validText(workspace, 160), 'Specify one Fewzen company or workspace ID')
  if (title !== undefined) check(workspace && validText(title, 180), 'A meeting title requires a Fewzen workspace')
  check(data.dryRun === undefined || typeof data.dryRun === 'boolean', 'Invalid dryRun')
  if (!data.dryRun) check(data.consent === true, 'Confirm AI participation and recording consent with consent=true', 403)
  return { url: data.url.startsWith('https:') ? data.url : 'https://' + data.url,
    mode, camera, workspace: workspace?.trim(), title: title?.trim() }
}

function launch(config) {
  const args = ['--managed', '--chrome']
  if (!config.workspace) args.push('--local')
  if (config.mode === 'silent') args.push('--listen-only')
  if (config.mode === 'manual') args.push('--manual')
  const { PATH, HOME, TMPDIR, USER, LANG, FEWZEN_MCP_KEY } = process.env
  const child = fork(join(root, 'fewzen/local.mjs'), args, {
    cwd: root, execArgv: [], stdio: ['pipe', 'ignore', 'ignore', 'ipc'],
    env: { PATH, HOME, TMPDIR, USER, LANG, FEWZEN_MCP_KEY: config.workspace ? FEWZEN_MCP_KEY : undefined,
      FEWZEN_CAMERA: config.camera, FEWZEN_MEET_URL: config.url, FEWZEN_MEET_WORKSPACE: config.workspace,
      FEWZEN_MEET_TITLE: config.title },
  })
  if (child.pid) spawn('/usr/bin/caffeinate', ['-i', '-w', String(child.pid)], { stdio: 'ignore' }).on('error', () => {})
  return child
}

// Only sessions started through this controller are addressable. Never enumerate local recordings.
export function meetController({ start = launch, probe = checkChromePort, dir = folder, now = Date.now } = {}) {
  const sessions = new Map(), requests = new Map()
  let active, reserving = false, closed = false
  const occupied = async () => !!active || reserving || await probe().then(() => false, () => true)
  const base = s => join(dir, s.info.recordId)
  function view(s) {
    const files = {}
    if (s.finished && s.info.recordId) {
      for (const [name, ext] of [['audio', '.m4a'], ['video', '.mp4']])
        if (existsSync(base(s) + ext)) files[name] = prefix + s.info.id + '/' + name
    }
    const { workspaceId, recordId, sync } = s.info
    const draft = workspaceId && s.saved ? 'https://fewzen.com/admin/workspaces/' + workspaceId + '/meetings/' + recordId : undefined
    return { ...s.info, draft, files, sync, path: prefix + s.info.id }
  }
  function cleanup() {
    for (const [id, s] of sessions) {
      if (!s.finished || now() < s.info.endedAt + 1800000) continue
      sessions.delete(id)
      for (const [key, item] of requests) if (item.s === s) requests.delete(key)
    }
  }
  function begin(config) {
    const id = randomUUID()
    const child = start(config)
    const s = { child, info: { id, status: 'starting', mode: config.mode, camera: config.camera,
      createdAt: now(), recording: false, heardAudio: false, sendingVideo: false, captions: false, entries: 0,
      speech: config.mode === 'silent' ? 'disabled' : 'idle', sync: config.workspace ? 'pending' : 'off' } }
    sessions.set(id, s)
    active = s
    child.stdin.on('error', () => {})
    child.on('message', event => {
      if (s.finished) return
      if (event.recordId && !/^meet-[0-9a-f-]{36}$/.test(event.recordId)) return
      if (s.info.status === 'ending') delete event.status
      if (event.sync === 'saved') s.saved = true
      if (event.status === 'connected') s.info.joinedAt = now()
      if (event.mode) s.changing = false
      Object.assign(s.info, event)
    })
    child.once('error', () => { s.info.error = 'Could not start Meet worker' })
    child.once('close', code => {
      s.finished = true
      s.info.endedAt = now()
      s.info.recording = false
      s.info.sendingVideo = false
      s.info.status = code === 0 || (s.cancelled && !s.info.joinedAt) ? 'ended' : 'failed'
      if (active === s) active = null
    })
    return s
  }
  function end(s) {
    if (s.finished || s.info.status === 'ending') return
    s.info.status = 'ending'
    s.cancelled = true
    // EOF also cancels during preflight, before the interactive commands are installed.
    s.child.stdin.end('leave\n')
  }
  async function handle(method, path, data, key) {
    cleanup()
    if (path === '/v1/meet/status') {
      const busy = await occupied()
      return { data: { busy, activeId: active?.info.id, modes: meetModes, cameras: meetCameras,
        voice: 'ming-tuned', worker: 'local', recordsOnAdmission: true } }
    }
    const [, , , , id, action] = path.split('/')
    if (method === 'GET') {
      const s = sessions.get(id)
      check(s, 'Unknown or expired Meet session', 404)
      if (!action) return { data: view(s) }
      if (action === 'transcript') {
        const lines = s.info.recordId ? JSON.parse(await readFile(base(s) + '.json', 'utf8')).lines : []
        return { data: { id, lines } }
      }
      check(view(s).files[action], 'Recording is not available', 404)
      const ext = action === 'audio' ? '.m4a' : '.mp4'
      return { file: base(s) + ext, name: id + ext }
    }
    const config = !id && joinOptions(data)
    if (config && data.dryRun) return { data: { dryRun: true, busy: await occupied(), mode: config.mode,
      camera: config.camera, sync: !!config.workspace } }
    if (!id || action === 'say' || key !== undefined)
      check(typeof key === 'string' && /^[\w.:-]{1,128}$/.test(key), 'Send a valid Idempotency-Key', 400)
    const hash = digest([path, data])
    if (key && requests.has(key)) {
      const previous = requests.get(key)
      check(previous.hash === hash, 'Idempotency-Key already used for a different request', 409)
      return { data: view(previous.s) }
    }
    let s
    if (!id) {
      check(!closed && !active && !reserving, 'A Meet session is already running', 409)
      reserving = true
      try {
        try { await probe() } catch { check(false, 'Chrome joiner is busy or unavailable', 409) }
        check(!closed, 'Studio is closing', 503)
        s = begin(config)
      } finally { reserving = false }
    } else {
      s = sessions.get(id)
      check(s, 'Unknown or expired Meet session', 404)
      keys(data, action === 'say' ? ['text'] : action === 'camera' ? ['camera'] : action === 'mode' ? ['mode'] : [])
      if (action === 'end') end(s)
      else {
        const info = s.info
        check(info.status === 'connected' && !s.changing && s.child.stdin.writable, 'Wait for a connected session', 409)
        let line
        if (action === 'say') {
          check(info.mode !== 'silent', 'Speech is locked off for this session', 403)
          check(['idle', 'failed'].includes(info.speech), 'Voice is busy', 409)
          check(validText(data.text, 210), 'Use one line of 1–210 characters')
          line = 'say ' + data.text.trim()
          info.speech = 'queued'
          info.speechRejected = false
        } else if (action === 'mode') {
          check(meetModes.includes(data.mode), 'Unknown mode')
          check(info.mode !== 'silent' || data.mode === 'silent', 'Silent mode is locked', 403)
          if (info.mode !== data.mode) {
            check(['idle', 'failed'].includes(info.speech), 'Wait for the current turn to finish', 409)
            s.changing = true
            line = 'speech ' + ({ silent: 'lock', manual: 'off', wake: 'on' })[data.mode]
          }
        } else if (action === 'camera') {
          check(meetCameras.includes(data.camera), 'Unknown camera')
          line = 'camera ' + data.camera
        } else {
          check(action === 'nod' && info.camera !== 'orb', 'Choose a portrait for nodding', 409)
          line = 'nod'
        }
        if (line) s.child.stdin.write(line + '\n')
      }
    }
    if (key) requests.set(key, { hash, s })
    return { data: view(s), status: 202 }
  }
  return { handle, close() { closed = true; if (active) end(active) } }
}
