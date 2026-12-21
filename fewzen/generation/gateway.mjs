// Cloudflare Tunnel points only to this listener, never directly to Studio.
import { createServer, request } from 'node:http'
import { liveRoute } from './live-routes.mjs'
import { meetRoute } from './meet-routes.mjs'
import { timingSafeEqual } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const readRoutes = new Set(['/', '/llms.txt', '/v1/guide.md', '/v1/cloud'])
const readAPI = /^\/v1\/(?:guide|health|openapi\.json|events|scenes|queue|capabilities|presets|avatars|voices|files|media|generations|productions)(?:\/|$)/
const writeAPI = /^\/v1\/(?:assets|media|generations|productions|batches|queue)(?:\/|$)/

export function gateway({ hostname, username, password, token }, port = 8791) {
  if (!hostname || !username || ![password, token].every(s => /^[\w-]{43}$/.test(s)))
    throw Error('Missing or invalid gateway configuration')
  const basic = Buffer.from('Basic ' + Buffer.from(username + ':' + password).toString('base64'))
  const bearer = Buffer.from('Bearer ' + token)
  return createServer((req, res) => {
    res.setHeader('Cache-Control', 'private, no-store')
    res.setHeader('Cloudflare-CDN-Cache-Control', 'no-store')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('X-Robots-Tag', 'noindex, nofollow')
    const reject = (status, error) => {
      res.writeHead(status, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ error }))
    }
    const h = req.headers
    if (h.host !== hostname || h['x-forwarded-proto'] !== 'https')
      return reject(403, 'Use the HTTPS address')
    res.setHeader('Strict-Transport-Security', 'max-age=86400')
    if (h.origin && h.origin !== 'https://' + hostname) return reject(403, 'Invalid origin')
    const auth = Buffer.from(h.authorization ?? '')
    const matches = expected => auth.length === expected.length && timingSafeEqual(auth, expected)
    const browser = matches(basic)
    if (!browser && !matches(bearer)) {
      res.setHeader('WWW-Authenticate', 'Basic realm="Fewzen Generation"')
      return reject(401, 'Authentication required')
    }
    const { method } = req
    // Only forward canonical origin-form paths. Never pass an alternate authority,
    // encoded separators or dot segments through to the loopback HTTP parser.
    const path = req.url.split('?')[0]
    if (!/^\/[\w./-]*$/.test(path) || path.includes('//') || /(?:^|\/)\.{1,2}(?:\/|$)/.test(path))
      return reject(400, 'Invalid path')
    if (path === '/v1/cloud/start')
      return reject(403, 'Use POST /v1/cloud/enable with a Studio bearer token for a 30-minute session')
    if (path === '/v1/cloud/enable' || path === '/v1/live/enable') {
      if (browser) return reject(403, 'Paid activation requires a Studio bearer token. Dashboard login cannot activate a GPU.')
      if (method !== 'POST') {
        res.setHeader('Allow', 'POST')
        return reject(405, 'Use POST with a JSON body to request activation')
      }
      if (req.url !== path) return reject(403, 'Send minutes in the JSON body without query parameters')
    }
    if (path === '/v1/cloud/enable/' || path === '/v1/live/enable/')
      return reject(400, 'Use POST ' + path.slice(0, -1) + ' without a trailing slash')
    if (method === 'POST' && browser && h.origin !== 'https://' + hostname)
      return reject(403, 'Use the dashboard or bearer authentication')
    // Only bearer clients may request paid compute. Never forward the Mac's
    // configurable start/stop routes or silently discard options in a query.
    const enable = !browser && req.url === '/v1/cloud/enable'
    const allow = method === 'POST' ? writeAPI.test(path) || enable :
      ['GET', 'HEAD'].includes(method) && (readRoutes.has(path) || readAPI.test(path))
    if (!allow && (browser || !(liveRoute(method, req.url) || meetRoute(method, req.url))))
      return reject(403, 'Route unavailable remotely')

    const headers = {}
    for (const key of ['content-type', 'content-length', 'range', 'x-file-name', 'idempotency-key'])
      if (h[key] !== undefined) headers[key] = h[key]
    // API discovery at the public origin must describe client routes only.
    const upstreamPath = path === '/v1/openapi.json' ? '/v1/guide/openapi.json' : path
    const upstream = request({ host: '127.0.0.1', port, path: upstreamPath, method, headers }, reply => {
      for (const key of ['content-type', 'content-length', 'accept-ranges', 'content-range',
        'content-disposition', 'content-security-policy', 'referrer-policy'])
        if (reply.headers[key] !== undefined) res.setHeader(key, reply.headers[key])
      res.writeHead(reply.statusCode)
      reply.on('error', () => res.destroy())
      reply.pipe(res)
    })
    upstream.on('error', () => {
      if (res.headersSent) res.destroy()
      else if (!res.destroyed) reject(502, 'Generation Studio unavailable')
    })
    res.on('close', () => upstream.destroy())
    req.on('error', () => upstream.destroy())
    req.pipe(upstream)
  })
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const config = JSON.parse(readFileSync(process.argv[2], 'utf8'))
  gateway(config).listen(8793, '127.0.0.1')
}
