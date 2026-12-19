import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { history } from './history.mjs'
import { start } from '../three/server.mjs'

async function lab(t) {
  const dir = await mkdtemp(join(tmpdir(), 'fewzen-history-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  async function open(process) {
    const server = await start(0, null, history(dir, process))
    t.after(() => server.close())
    const origin = 'http://127.0.0.1:' + server.address().port
    return {
      get: (name, headers) => fetch(origin + '/history/' + name, { headers }),
      post: (name, data, headers = {}) =>
        fetch(origin + '/history/' + name, {
          method: 'POST',
          headers: { origin, ...headers },
          body: typeof data === 'string' ? data : JSON.stringify(data),
        }),
    }
  }
  return { dir, open }
}
test('Recordings are ordered, local only, private and recoverable across restarts', async (t) => {
  const { dir, open } = await lab(t)
  const { post, get } = await open()
  assert.equal((await post('start', {}, { origin: 'https://example.com' })).status, 403)
  const { id } = await (await post('start', { model: 'test' })).json()
  assert.equal((await stat(join(dir, id))).mode & 0o077, 0)
  const append = (n, data) => post(id + '/media', data, { 'x-sequence': String(n) })
  assert.equal((await append(1, 'bad')).status, 409)
  assert.ok((await append(0, 'hello')).ok)
  assert.ok((await append(1, ' world')).ok)
  assert.equal(await (await get(id + '/source.webm', { Range: 'bytes=6-10' })).text(), 'world')
  assert.equal((await get(id + '/source.webm', { Range: 'bytes=99-' })).status, 416)
  assert.equal((await get(id + '/.env')).status, 403)
  const processed = []
  const next = await open(async (_, meta) => processed.push(meta))
  const list = await (await next.get('list')).json()
  assert.equal(list[0].id, id)
  assert.equal(processed[0].incomplete, true)
})
test('Events redact credentials, seal the session and flag missing chunks', async (t) => {
  const { open } = await lab(t)
  const processed = []
  const { get, post } = await open(async (_, m) => processed.push(m))
  const { id } = await (await post('start', { model: 'test' })).json()
  await post(id + '/events', [
    {
      type: 'tool',
      input: { password: 'sensitive', secret: 'sensitive', nested: ['Bearer sensitive'], audio_tokens: 12 },
    },
  ])
  const saved = await (await get(id + '/events.jsonl')).text()
  assert.doesNotMatch(saved, /sensitive/)
  assert.equal(JSON.parse(saved).input.audio_tokens, 12)
  await post(id + '/finish', { chunks: 1, durationMs: 9000, outcome: 'Ended' })
  assert.equal(processed[0].incomplete, true)
  assert.equal((await post(id + '/events', [])).status, 404)
})
