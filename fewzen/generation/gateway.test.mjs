import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer, request } from 'node:http'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gateway } from './gateway.mjs'
import { start as studio } from './server.mjs'

const cfg = { hostname: 'studio.example', username: 'test', password: 'a'.repeat(43), token: 'b'.repeat(43) }
const api = { Authorization: 'Bearer ' + cfg.token }
const basic = { Authorization: 'Basic ' + Buffer.from(cfg.username + ':' + cfg.password).toString('base64') }

test('tunnel requires credentials, restricts local controls and forwards media safely', async t => {
  const seen = []
  const origin = createServer((req, res) => {
    seen.push({ path: req.url, headers: req.headers })
    req.resume()
    res.writeHead(206, { 'Content-Range': 'bytes 0-2/5' })
    res.end('abc')
  })
  const start = async server => {
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    t.after(() => server.close())
    return server.address().port
  }
  const port = await start(gateway(cfg, await start(origin)))
  const send = (path, method = 'GET', headers = {}) => new Promise((resolve, reject) => {
    const req = request({
      host: '127.0.0.1', port, method, path,
      headers: { Host: cfg.hostname, 'X-Forwarded-Proto': 'https', ...headers },
    }, res => {
      res.resume()
      res.on('end', () => resolve(res))
    })
    req.on('error', reject)
    req.end()
  })
  assert.equal((await send('/')).statusCode, 401)
  assert.equal((await send('/v1/guide/references')).statusCode, 401)
  assert.equal((await send('/v1/guide', 'POST', api)).statusCode, 403)
  assert.equal((await send('/v1/health', 'GET', { Authorization: 'Bearer bad' })).statusCode, 401)
  assert.equal((await send('/', 'GET', { ...basic, 'X-Forwarded-Proto': 'http' })).statusCode, 403)
  assert.equal((await send('/', 'GET', { ...basic, Host: 'other.example' })).statusCode, 403)
  assert.equal((await send('/v1/productions', 'POST', basic)).statusCode, 403)
  assert.equal((await send('/v1/productions', 'POST', { ...basic, Origin: 'https://evil.example' })).statusCode, 403)
  for (const path of ['/v1/cloud/start', '/v1/cloud/stop', '/v1/chat/completions', '/v1/queue/../cloud/start', '/v1/queue/%2e%2e/cloud/start', '//v1/cloud/start'])
    assert.ok([400, 403].includes((await send(path, 'POST', api)).statusCode))
  assert.equal(seen.length, 0)
  await send('/v1/productions', 'POST', { ...basic, Origin: 'https://' + cfg.hostname })
  const file = await send('/v1/files/prod_1/video.mp4', 'GET', { ...api, Range: 'bytes=0-2', Cookie: 'a=b' })
  assert.equal(file.statusCode, 206)
  assert.equal(file.headers['content-range'], 'bytes 0-2/5')
  assert.match(file.headers['cache-control'], /no-store/)
  assert.equal(seen.length, 2)
  assert.equal(seen[1].headers.range, 'bytes=0-2')
  await send('/v1/guide/references', 'GET', api)
  assert.equal(seen[2].path, '/v1/guide/references')
  for (const { headers } of seen) {
    assert.equal(headers.host, '127.0.0.1:' + origin.address().port)
    for (const key of ['authorization', 'origin', 'cookie', 'x-forwarded-proto'])
      assert.equal(headers[key], undefined)
  }
})

test('only a bearer client can explicitly enable a fixed half-hour RunPod session', async t => {
  const home = await mkdtemp(join(tmpdir(), 'fewzen-enable-'))
  const calls = []
  const current = () => ({ status: calls.length ? 'starting' : 'offline' })
  const capacity = { available: false, detail: 'No secure RTX 4090 available.' }
  let checks = 0
  const service = await studio(home, 0, undefined, {
    current, ready: () => false, touch() {}, close() {},
    async checkCapacity() { checks++; return capacity },
    start(...args) {
      if (calls.length) throw Object.assign(Error('Already starting'), { status: 409 })
      calls.push(args)
      return current()
    },
  })
  const proxy = gateway(cfg, Number(new URL(service.url).port))
  proxy.listen(0, '127.0.0.1')
  await once(proxy, 'listening')
  t.after(async () => {
    proxy.close()
    service.close()
    await rm(home, { recursive: true, force: true })
  })
  const send = (body, headers = api, path = '/v1/cloud/enable') => new Promise((resolve, reject) => {
    const req = request({
      host: '127.0.0.1', port: proxy.address().port, path, method: body === undefined ? 'GET' : 'POST',
      headers: { Host: cfg.hostname, 'X-Forwarded-Proto': 'https', 'Content-Type': 'application/json', ...headers },
    }, async res => {
      let text = ''
      for await (const chunk of res) text += chunk
      resolve({ status: res.statusCode, body: JSON.parse(text) })
    })
    req.on('error', reject)
    req.end(JSON.stringify(body))
  })
  const fixed = { minutes: 30 }
  assert.equal((await send(fixed, {})).status, 401)
  for (const headers of [basic, { ...basic, Origin: 'https://' + cfg.hostname }]) {
    const blocked = await send(fixed, headers)
    assert.equal(blocked.status, 403)
    assert.match(blocked.body.error, /bearer token/i)
  }
  const privateRoute = await send(fixed, api, '/v1/cloud/start')
  assert.equal(privateRoute.status, 403)
  assert.match(privateRoute.body.error, /POST \/v1\/cloud\/enable/)
  assert.equal((await send(fixed, api, '/v1/cloud/enable/')).status, 400)
  assert.equal((await send(fixed, { ...api, 'Content-Type': 'text/plain' })).status, 415)
  assert.equal((await send(fixed, api, '/v1/cloud/enable?minutes=60')).status, 403)
  assert.equal((await send(undefined)).status, 405)
  const discovery = await send(undefined, api, '/v1/openapi.json')
  assert.equal(discovery.status, 200)
  assert.deepEqual(discovery.body, (await send(undefined, api, '/v1/guide/openapi.json')).body)
  assert.deepEqual(discovery.body.security, [{ bearerAuth: [] }])
  assert.ok(discovery.body.paths['/v1/cloud/enable'].post)
  assert.equal(discovery.body.paths['/v1/cloud/start'], undefined)
  assert.equal(discovery.body.paths['/v1/cloud/stop'], undefined)
  const probe = { ...fixed, dryRun: true }
  assert.equal((await send(probe, basic)).status, 403)
  assert.deepEqual(await send(probe), { status: 200, body: { ...probe, status: 'offline', capacity } })
  for (const dryRun of [false, 1, null, 'true', 'false'])
    assert.equal((await send({ ...fixed, dryRun })).status, 422)
  for (const body of [null, [], {}, { hours: 1 }, { minutes: '30' }, { minutes: 15 }, { minutes: 60 },
    { ...probe, minutes: 60 }, { ...fixed, dryrun: true },
    { ...fixed, keepWarm: true }, { ...fixed, hours: 2 }])
    assert.equal((await send(body)).status, 422)
  assert.deepEqual(calls, [])
  assert.equal(checks, 1)
  const results = await Promise.all([send(fixed), send(fixed)])
  assert.deepEqual(results.map(r => r.status).sort(), [202, 409])
  assert.deepEqual(await send(probe), { status: 200, body: { ...probe, status: 'starting', capacity } })
  assert.deepEqual(calls, [[0.5, false]])
  assert.deepEqual(results.find(r => r.status === 202).body, { status: 'starting' })
  assert.deepEqual(await send(undefined, api, '/v1/cloud'), { status: 200, body: { status: 'starting' } })
})
