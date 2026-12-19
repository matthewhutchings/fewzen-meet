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
  for (const path of ['/live/session', '/live/realtime'])
    assert.equal(await (await post(path)).text(), 'v=0\r\n')
  assert.equal(JSON.parse(requests[0][1].body).transport.sdp, offer)
  assert.equal(requests[1][1].body.get('sdp'), offer)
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
