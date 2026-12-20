import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer, request } from 'node:http'
import { once } from 'node:events'
import { gateway } from './gateway.mjs'

test('tunnel requires credentials, restricts local controls and forwards media safely', async t => {
  const cfg = { hostname: 'studio.example', username: 'test', password: 'a'.repeat(43), token: 'b'.repeat(43) }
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
  const api = { Authorization: 'Bearer ' + cfg.token }
  const basic = { Authorization: 'Basic ' + Buffer.from(cfg.username + ':' + cfg.password).toString('base64') }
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
