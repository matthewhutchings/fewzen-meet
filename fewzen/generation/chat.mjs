import { timingSafeEqual } from 'node:crypto'
import { parseEnv } from 'node:util'
import { readFile } from 'node:fs/promises'
import { pipeline } from 'node:stream/promises'
import { session } from './cloud.mjs'
import { check } from './options.mjs'

// Only relay these two routes on loopback. Never send the queue's admin token.
export async function chat(req, res, path, body) {
  check(req.socket.localAddress === '127.0.0.1', 'Use the HTTPS pod URL for remote access', 403)
  const s = session()
  check(s && Date.parse(s.stopAt) > Date.now(), 'Start the queue GPU first', 503)
  const config = await readFile(
    new URL('../../.fewzen-avatar/cloud-queue/deepseek.env', import.meta.url),
    'utf8',
  ).catch(() => '')
  const key = parseEnv(config).OPENAI_API_KEY
  check(key, 'Queue chat unavailable', 503)
  const expected = Buffer.from('Bearer ' + key),
    auth = Buffer.from(req.headers.authorization ?? '')
  check(auth.length === expected.length && timingSafeEqual(auth, expected), 'Invalid API key', 401)
  const data = req.method === 'POST' ? await body(req, 4194304) : undefined
  const controller = new AbortController()
  res.on('close', () => controller.abort())
  const upstream = await fetch('https://' + s.id + '-8080.proxy.runpod.net' + path, {
    method: req.method,
    redirect: 'error',
    body: data,
    headers: { Authorization: req.headers.authorization, 'Content-Type': 'application/json' },
    signal: AbortSignal.any([controller.signal, AbortSignal.timeout(915000)]),
  }).catch(() => null)
  check(upstream, 'Queue chat unavailable', 503)
  const type = upstream.headers.get('content-type') ?? ''
  check(type.startsWith('application/json') || type.startsWith('text/event-stream'), 'Worker connecting', 503)
  res.writeHead(upstream.status, { 'Content-Type': type, 'Cache-Control': 'no-store' })
  await pipeline(upstream.body, res).catch(() => res.destroy())
}
