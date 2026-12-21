import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer, request } from 'node:http'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gateway } from '../generation/gateway.mjs'
import { start as studio } from '../generation/server.mjs'
import { liveAPI } from './live-api.mjs'

test('live control crosses the bearer gateway, caller consent and microphone stay private', async t => {
  const home = await mkdtemp(join(tmpdir(), 'live-test-'))
  const cfg = { hostname: 'live.example', username: 'test', password: 'x'.repeat(43), token: 'y'.repeat(43) }
  let time = Date.now(), starts = 0, online = false
  const cloud = {
    status: () => online ? { status: 'online', stopAt: time + 1800000 } : { status: 'offline' },
    start() { starts++; return { status: 'starting' } },
    touch() {},
  }
  const live = liveAPI(cloud, () => true, () => time)
  const backend = createServer((req, res) => live(req, res, req.url, req.headers.host))
  backend.listen(0, '127.0.0.1')
  await once(backend, 'listening')
  const service = await studio(home, 0, undefined, null, backend.address().port)
  const edge = gateway(cfg, Number(new URL(service.url).port))
  edge.listen(0, '127.0.0.1')
  await once(edge, 'listening')
  t.after(async () => {
    edge.close()
    service.close()
    backend.close()
    await rm(home, { recursive: true, force: true })
  })
  const send = (path, body, auth = 'Bearer ' + cfg.token) => new Promise((resolve, reject) => {
    const req = request({
      host: '127.0.0.1', port: edge.address().port, path, method: body === undefined ? 'GET' : 'POST',
      headers: { Host: cfg.hostname, Origin: 'https://' + cfg.hostname, 'X-Forwarded-Proto': 'https',
        Authorization: auth, 'Content-Type': 'application/json' },
    }, async res => {
      let text = ''
      for await (const part of res) text += part
      resolve({ status: res.statusCode, ...JSON.parse(text), http: res.statusCode })
    })
    req.on('error', reject)
    req.end(JSON.stringify(body))
  })
  const root = '/v1/live/', enable = root + 'enable', sessions = root + 'sessions'
  const basic = 'Basic ' + Buffer.from(cfg.username + ':' + cfg.password).toString('base64')
  assert.equal((await send(root + 'status', undefined, '')).http, 401)
  assert.equal((await send(root + 'status', undefined, basic)).http, 403)
  assert.equal((await send(enable, { minutes: 30 }, basic)).http, 403)
  assert.equal((await send(enable + '?minutes=40', { minutes: 30 })).http, 403)
  for (const path of ['/live/matthew', '/speak', '/history/start', '/fewzen/connect', root + 'stop'])
    assert.equal((await send(path, {})).http, 403)
  for (const body of [{}, { minutes: 31 }, { minutes: '30' }, { minutes: 30, keepWarm: true }])
    assert.equal((await send(enable, body)).http, 422)
  assert.equal((await send(sessions, { worker: 'runpod' })).http, 409)
  assert.equal((await send(sessions, { worker: 'local', voice: 'cedar' })).http, 422)
  assert.equal(starts, 0)
  assert.equal((await send(enable, { minutes: 30 })).http, 202)
  assert.equal(starts, 1)
  online = true
  const session = await send(sessions, { worker: 'runpod' })
  assert.equal(session.http, 201)
  assert.equal(session.voice, 'ming-tuned')
  assert.equal(session.status, 'waiting')
  assert.equal(session.stopAt, time + 1800000)
  assert.equal((await send(sessions, { worker: 'local' })).http, 409)
  const path = sessions + '/' + session.id
  const origin = 'http://127.0.0.1:' + backend.address().port
  assert.equal(session.joinUrl, origin + '/live#' + session.id)
  assert.equal((await send(path + '/transcript')).http, 403)
  const client = '/live/client/' + session.id + '/'
  assert.equal((await send(client + 'join', { share: true })).http, 403)
  const direct = (suffix, body) => fetch(origin + client + suffix, {
    method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  })
  assert.equal((await direct('join', { share: true })).status, 200)
  assert.equal((await direct('join', { share: false })).status, 409)
  assert.equal((await send(path)).status, 'waiting')
  await direct('pulse', { ready: true })
  assert.equal((await send(path)).status, 'connected')
  await direct('pulse', { captions: [{ speaker: 'Matthew', text: 'Good morning.' }] })
  assert.equal((await send(path + '/transcript')).captions[0].text, 'Good morning.')
  assert.equal((await send(path + '/end', {})).status, 'ended')
  assert.equal((await direct('pulse', {})).status, 410)
  assert.equal((await send(path + '/end', {})).status, 'ended')
  time += 1800001
  assert.equal((await send(path + '/transcript')).http, 404)
  const local = await send(sessions, { worker: 'local' })
  time = local.stopAt + 1
  assert.equal((await send(sessions + '/' + local.id)).status, 'ended')
  assert.equal(starts, 1)
})
