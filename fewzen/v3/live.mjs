// Loopback-only demo. No provider credentials in the browser or the LAN queue.
import { readFile, lstat } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { parseEnv } from 'node:util'
import { start } from '../three/server.mjs'

const config = new URL('../../.env', import.meta.url)
const sample = new URL(
  '../../.fewzen-avatar/three-test/queue-review/performance-v2/narration.wav',
  import.meta.url,
)
const assets = new Map([
  ['/live', ['text/html; charset=utf-8', new URL('./live.html', import.meta.url)]],
  ['/call.mjs', ['text/javascript', new URL('./call.mjs', import.meta.url)]],
  ['/tap.mjs', ['text/javascript', new URL('./tap.mjs', import.meta.url)]],
  ['/sample.wav', ['audio/wav', sample]],
])

async function apiKey() {
  if (process.env.OPENAI_API_KEY) return process.env.OPENAI_API_KEY
  const stat = await lstat(config).catch(() => null)
  if (!stat?.isFile() || stat.uid !== process.getuid()) return
  return parseEnv(await readFile(config, 'utf8')).OPENAI_API_KEY
}

export function routes(key = apiKey, request = fetch) {
  let pending = false
  return async (req, res, path, host) => {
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
      return send(200, JSON.stringify({ enabled: !!(await key()) }), 'application/json')
    if (!['/live/session', '/live/realtime'].includes(path)) return false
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
    if (pending) return send(409, 'Connection in progress')
    pending = true
    try {
      const headers = { Authorization: 'Bearer ' + secret }
      const instructions =
        'You are Matthew, an AI voice demo for Fewzen. Speak conversationally in British English. Keep answers brief and let the caller interrupt. You have no access to private records or external tools.'
      const live = path === '/live/session'
      let body
      if (live) {
        headers['Content-Type'] = 'application/json'
        body = JSON.stringify({
          session: { model: 'gpt-live-1.2', instructions },
          transport: { type: 'webrtc', sdp },
        })
      } else {
        body = new FormData()
        body.set('sdp', sdp)
        body.set(
          'session',
          JSON.stringify({
            type: 'realtime',
            model: 'gpt-realtime-2.1',
            instructions,
            audio: { output: { voice: 'cedar' } },
          }),
        )
      }
      const response = await request(
        'https://api.openai.com/v1/' + (live ? 'live/sessions' : 'realtime/calls'),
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
      const answer = live ? (await response.json()).transport?.sdp : await response.text()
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
  const server = await start(8793, null, routes())
  console.log('Open http://127.0.0.1:' + server.address().port + '/live')
}
