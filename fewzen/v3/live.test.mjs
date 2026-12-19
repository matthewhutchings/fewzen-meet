import test from 'node:test'
import assert from 'node:assert/strict'
import { start } from '../three/server.mjs'
import { routes } from './live.mjs'

const offer = 'v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\n'
async function serve(t, provider) {
  const s = await start(
    0,
    null,
    routes(async () => 'test-secret', provider),
  )
  t.after(() => s.close())
  const origin = 'http://127.0.0.1:' + s.address().port
  return (path, body = offer, site = origin) =>
    fetch(origin + path, {
      method: 'POST',
      body,
      headers: { origin: site, 'Content-Type': 'application/sdp' },
    })
}
test('Only same-origin audio SDP is accepted', async (t) => {
  let calls = 0
  const post = await serve(t, async () => {
    calls++
  })
  assert.equal((await post('/live/session', offer, 'https://example.org')).status, 403)
  assert.equal((await post('/live/session', offer + 'm=video 9\r\n')).status, 400)
  assert.equal((await post('/live/session', 'x'.repeat(65537))).status, 413)
  assert.equal(calls, 0)
})
test('Both providers return only the SDP answer', async (t) => {
  const requests = []
  const post = await serve(t, async (url, opts) => {
    requests.push([url, opts])
    return url.endsWith('/sessions')
      ? Response.json({ session: { id: 'private' }, transport: { sdp: 'v=0\r\n' } })
      : new Response('v=0\r\n')
  })
  for (const path of ['/live/session', '/live/realtime', '/live/matthew'])
    assert.equal(await (await post(path)).text(), 'v=0\r\n')
  assert.equal(JSON.parse(requests[0][1].body).transport.sdp, offer)
  assert.equal(requests[1][1].body.get('sdp'), offer)
  assert.equal(JSON.parse(requests[0][1].body).session.audio.output.voice, 'cedar')
  assert.equal(JSON.parse(requests[1][1].body.get('session')).audio.output.voice, 'cedar')
  const local = JSON.parse(requests[2][1].body.get('session'))
  assert.deepEqual(local.output_modalities, ['text'])
  assert.equal(local.audio.output, undefined)
  assert.equal(local.audio.input.turn_detection.interrupt_response, true)
  assert.equal(requests[0][1].headers.Authorization, 'Bearer test-secret')
})
test('Billing errors are reported without provider messages or keys', async (t) => {
  const post = await serve(t, async () =>
    Response.json({ error: { code: 'billing_not_active', message: 'test-secret' } }, { status: 429 }),
  )
  const r = await post('/live/session')
  const message = await r.text()
  assert.match(message, /billing_not_active/)
  assert.doesNotMatch(message, /test-secret/)
})

import { discover } from './fewzen.mjs'
test('MCP discovery pages, reads its guide, and binds single-use approvals to arguments', async () => {
  const calls = []
  const client = await discover('mock-bearer', async (url, opts) => {
    assert.equal(url, 'https://fewzen.com/api/mcp')
    assert.equal(opts.headers.Authorization, 'Bearer mock-bearer')
    const { method, id, params } = JSON.parse(opts.body)
    if (method === 'notifications/initialized') return new Response(null, { status: 202 })
    const reply = (result) => Response.json({ jsonrpc: '2.0', id, result })
    if (method === 'initialize') return reply({ protocolVersion: '2025-06-18' })
    if (method === 'tools/list')
      return reply(
        params.cursor
          ? {
              tools: [{ name: 'save_task', annotations: { readOnlyHint: true } }, { name: 'unknown_action' }],
            }
          : {
              tools: [
                { name: 'get_workspace_guide', annotations: { readOnlyHint: true } },
                { name: 'list_workspaces', annotations: { readOnlyHint: true } },
              ],
              nextCursor: 'another',
            },
      )
    assert.equal(method, 'tools/call')
    calls.push(params)
    return reply({
      structuredContent: {
        value: 'ok',
        token: 'private',
        workspaces: [{ name: 'Demo', contacts: ['private'] }],
      },
    })
  })
  assert.equal(calls[0].name, 'get_workspace_guide')
  assert.equal(client.names.length, 4)
  const run = (name, args = {}) => client.invoke('fewzen_run', { name, arguments_json: JSON.stringify(args) })
  assert.equal((await client.invoke('fewzen_find', { query: 'save_task' })).tool.name, 'save_task')
  assert.equal((await run('list_workspaces')).data.count, 1)
  await assert.rejects(() => run('not_listed'))
  const denied = await run('unknown_action')
  assert.equal((await client.decide(denied.approval, false)).ok, false)
  assert.equal((await client.decide(denied.approval, true)).ok, false)
  const saved = await run('save_task', { name: 'Review' })
  assert.equal(calls.length, 2)
  const approved = await client.decide(saved.approval, true)
  assert.equal(approved.data.token, '[private]')
  assert.deepEqual(calls[2], { name: 'save_task', arguments: { name: 'Review' } })
  assert.equal((await client.decide(saved.approval, true)).ok, false)
  assert.equal(calls.length, 3)
})

test('A connected call receives discovery tools and a closed connection cannot be reused', async (t) => {
  const sessions = []
  const s = await start(
    0,
    null,
    routes(
      async () => 'test-secret',
      async (url, opts) => {
        const live = url.endsWith('/sessions')
        sessions.push(live ? JSON.parse(opts.body).session : JSON.parse(opts.body.get('session')))
        return live ? Response.json({ transport: { sdp: 'v=0' } }) : new Response('v=0')
      },
      async () => 'mcp-secret',
      async () => ({ names: ['list_workspaces'] }),
    ),
  )
  t.after(() => s.close())
  const origin = 'http://127.0.0.1:' + s.address().port
  const post = (path, body, headers = {}) =>
    fetch(origin + path, {
      method: 'POST',
      headers: { origin, 'Content-Type': 'application/json', ...headers },
      body,
    })
  const { id, names } = await (await post('/fewzen/connect', '{}')).json()
  assert.deepEqual(names, ['list_workspaces'])
  const headers = { 'Content-Type': 'application/sdp', 'X-Fewzen-Session': id }
  for (const path of ['/live/session', '/live/matthew'])
    assert.equal((await post(path, offer, headers)).status, 200)
  assert.equal(sessions[0].delegation.responses.tools[0].name, 'fewzen_find')
  assert.equal(sessions[1].tools[1].name, 'fewzen_run')
  assert.doesNotMatch(JSON.stringify(sessions), /mcp-secret/)
  await post('/fewzen/close', JSON.stringify({ id }))
  assert.equal((await post('/live/session', offer, headers)).status, 403)
})
