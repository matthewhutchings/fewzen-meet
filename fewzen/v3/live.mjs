import { liveAPI } from './live-api.mjs'
import { liveCloud } from './voice-cloud.mjs'
import { history } from './history.mjs'
// Loopback-only demo. No provider credentials in the browser or the LAN queue.
import { readFile, lstat } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { parseEnv } from 'node:util'
import { approvalRules, approvalPrompt, discover, tools, instructions as guidance } from './fewzen.mjs'
import { randomUUID } from 'node:crypto'
import { start } from '../three/server.mjs'

const config = new URL('../../.env', import.meta.url)
const assets = new Map([
  ['/history', ['text/html; charset=utf-8', new URL('./history.html', import.meta.url)]],
  ['/record.mjs', ['text/javascript', new URL('./record.mjs', import.meta.url)]],
  ['/live', ['text/html; charset=utf-8', new URL('./live.html', import.meta.url)]],
  ['/actions.mjs', ['text/javascript', new URL('./actions.mjs', import.meta.url)]],
  ['/stage.mjs', ['text/javascript', new URL('./stage.mjs', import.meta.url)]],
  ['/call.mjs', ['text/javascript', new URL('./call.mjs', import.meta.url)]],
  ['/tap.mjs', ['text/javascript', new URL('./tap.mjs', import.meta.url)]],
])

async function credential(name) {
  if (process.env[name]) return process.env[name]
  const stat = await lstat(config).catch(() => null)
  if (!stat?.isFile() || stat.uid !== process.getuid()) return
  return parseEnv(await readFile(config, 'utf8'))[name]
}

export function routes(
  key = () => credential('OPENAI_API_KEY'),
  request = fetch,
  mcpKey = () => credential('FEWZEN_MCP_KEY'),
  connect = discover,
  cloud = { status: () => ({ status: 'offline' }), start: () => { throw Error('Live GPU management disabled') } },
) {
  const live = liveAPI(cloud, async () => !!(await key()))
  const archive = history()
  const connections = new Map()
  const expire = setInterval(() => {
    for (const [id, c] of connections) if (c.until < Date.now()) connections.delete(id)
  }, 60000)
  expire.unref()
  let pending = false
  return async (req, res, path, host) => {
    if (await live(req, res, path, host)) return true
    if (path.startsWith('/history/')) return archive(req, res, path, host)
    function send(status, value, type = 'text/plain') {
      res.writeHead(status, { 'Content-Type': type, 'X-Content-Type-Options': 'nosniff' })
      res.end(value)
      return true
    }
    if (req.method === 'GET' && assets.has(path)) {
      const [type, file] = assets.get(path)
      return send(200, await readFile(file), type)
    }
    if (path === '/live/status' && req.method === 'GET')
      return send(
        200,
        JSON.stringify({ enabled: !!(await key()), fewzen: !!(await mcpKey()), cloud: cloud.status() }),
        'application/json',
      )
    if (path.startsWith('/fewzen/')) {
      if (
        req.method !== 'POST' ||
        req.headers.origin !== 'http://' + host ||
        req.headers['content-type'] !== 'application/json'
      )
        return send(403, 'Local requests only')
      const json = (value) => send(200, JSON.stringify(value), 'application/json')
      let raw = ''
      req.setEncoding('utf8')
      for await (const chunk of req) {
        raw += chunk
        if (raw.length > 100000) return send(413, 'Request too large')
      }
      try {
        const p = JSON.parse(raw)
        const secret = await mcpKey()
        if (!secret) return send(503, 'Set FEWZEN_MCP_KEY in .env')
        if (path === '/fewzen/connect') {
          const level = p.level === undefined ? 'review' : p.level
          if (typeof level !== 'string' || !Object.hasOwn(approvalRules, level))
            return send(400, 'Unknown approval level')
          const api = await connect(secret, undefined, level)
          const id = randomUUID()
          connections.set(id, { api, secret, level, until: Date.now() + 3600000 })
          return json({ id, names: api.names, level })
        }
        const c = connections.get(p.id)
        if (!c || c.secret !== secret || c.until < Date.now()) return send(403, 'Reconnect to Fewzen')
        if (path === '/fewzen/close') {
          connections.delete(p.id)
          return json({ closed: true })
        }
        if (path === '/fewzen/invoke') return json(await c.api.invoke(p.method, p.params))
        if (path === '/fewzen/decide') return json(await c.api.decide(p.approval, p.approve))
        return send(404, 'Unknown route')
      } catch {
        return send(502, 'Fewzen request failed. Check permissions and current state before retrying.')
      }
    }
    if (path === '/live/session' || path === '/live/realtime') return send(410, 'Use Matthew with Ming Tuned')
    if (path !== '/live/matthew') return false
    if (req.method !== 'POST' || req.headers.origin !== 'http://' + host)
      return send(403, 'Local requests only')
    if (req.headers['content-type'] !== 'application/sdp') return send(415, 'Expected SDP')
    let sdp = ''
    for await (const chunk of req) {
      sdp += chunk
      if (sdp.length > 65536) return send(413, 'Offer too large')
    }
    const media = sdp.match(/^m=\S+/gm) ?? []
    if (
      !sdp.startsWith('v=0') ||
      media.length !== 2 ||
      !media.includes('m=audio') ||
      !media.includes('m=application')
    )
      return send(400, 'Expected an audio call')
    const secret = await key()
    if (!secret) return send(503, 'Configure OPENAI_API_KEY on the Mac first.')
    const token = req.headers['x-fewzen-session']
    const link = connections.get(token)
    if (token && (!link || link.until < Date.now() || link.secret !== (await mcpKey())))
      return send(403, 'Reconnect to Fewzen')
    if (pending) return send(409, 'Connection in progress')
    pending = true
    try {
      const headers = { Authorization: 'Bearer ' + secret }
      const intro =
        'You are Matthew, an AI voice demo for Fewzen. Speak conversationally in British English. Keep answers brief and let the caller interrupt.'
      const rules = link
        ? guidance +
          approvalPrompt(link.level) +
          ' The server guide is available via get_workspace_guide. Use fewzen_find for schemas. Available names: ' +
          link.api.names.join(', ')
        : ''
      const instructions = intro +
        (link ? ' ' + rules + ' Check email by project. Ask which company if unclear. Wait for results before reporting findings.'
          : ' You have no access to private records or external tools.') +
        ' Speak in short turns. Answer directly in one natural sentence, usually under twelve words. ' +
        'Use contractions. A brief hesitation is fine when you are genuinely thinking. Avoid stock openings, lists and markdown. Spell out dates and numbers.'
      const body = new FormData()
      body.set('sdp', sdp)
      body.set('session', JSON.stringify({
        type: 'realtime',
        model: 'gpt-realtime-2.1',
        ...(link ? { tools } : {}),
        instructions,
        output_modalities: ['text'],
        audio: {
          input: {
            turn_detection: { type: 'server_vad', create_response: true, interrupt_response: true },
            ...(req.headers['x-live-transcript'] === 'yes' ? { transcription: { model: 'gpt-4o-mini-transcribe' } } : {}),
          },
        },
      }))
      const response = await request(
        'https://api.openai.com/v1/realtime/calls',
        { method: 'POST', headers, body, signal: AbortSignal.timeout(20000), redirect: 'error' },
      )
      if (!response.ok) {
        const error = (await response.json().catch(() => null))?.error
        const code = [error?.code, error?.type].find((x) => typeof x === 'string' && /^[a-z_]{2,48}$/.test(x))
        const reason =
          code === 'insufficient_quota' || /quota|billing|credit balance/i.test(error?.message || '')
            ? 'Check API credits and the project spending limit.'
            : 'Check project access and rate limits.'
        return send(
          502,
          'OpenAI declined the session (' +
            [response.status, code].filter(Boolean).join(' · ') +
            '). ' +
            reason,
        )
      }
      const answer = await response.text()
      if (!answer?.startsWith('v=0')) throw Error('Invalid answer')
      return send(200, answer, 'application/sdp')
    } catch {
      return send(502, 'Could not establish an OpenAI connection.')
    } finally {
      pending = false
    }
  }
}
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const cloud = liveCloud()
  await cloud.probe()
  const server = await start(8794, null, routes(undefined, undefined, undefined, undefined, cloud))
  console.log('Open http://127.0.0.1:' + server.address().port + '/live')
}
