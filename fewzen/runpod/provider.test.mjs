import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fork } from 'node:child_process'
import { once } from 'node:events'
import { copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { checkCapacity, placement } from './provider.mjs'

const card = {
  price: { secure: 0.89 }, availability: 'LOW',
  dataCenters: [
    { id: 'EUR-NO-1', availability: 'HIGH' }, { id: 'EUR-IS-2', availability: 'LOW' },
    { id: 'EU-RO-1', availability: 'NONE' },
  ],
}

test('capacity probe only reads the secure catalog with the same filters used for deployment', async () => {
  const calls = []
  const read = async (...args) => { calls.push(args); return card }
  const probe = await checkCapacity(() => read)
  assert.equal(probe.available, true)
  assert.equal(probe.rate, 0.89)
  assert.deepEqual(probe.dataCenterIds, ['EUR-IS-2'])
  assert.equal(calls.length, 1)
  assert.equal(calls[0].length, 1)
  const [path, query] = calls[0][0].split('?')
  assert.equal(decodeURIComponent(path), 'catalog/gpus/NVIDIA GeForce RTX 4090')
  assert.deepEqual(Object.fromEntries(new URLSearchParams(query)),
    { include: 'AVAILABILITY', product: 'POD', count: '1', minCudaVersion: '12.6', cloud: 'SECURE' })
})

test('missing, unapproved, exhausted or over-budget stock cannot be allocated', async () => {
  for (const changes of [
    { dataCenters: undefined }, { dataCenters: [card.dataCenters[0], card.dataCenters[2]] },
    { availability: 'NONE' }, ...[0.90, 0, null, undefined, '0.89'].map(secure => ({ price: { secure } })),
  ]) {
    const read = async () => ({ ...card, ...changes })
    await assert.rejects(placement(read))
    assert.equal((await checkCapacity(() => read)).available, false)
  }
})

// Run the actual CLI in an isolated directory with a dummy key and no network.
async function launch(t, stock, problem, status) {
  const root = await mkdtemp(join(tmpdir(), 'fewzen-runpod-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const dir = join(root, 'fewzen', 'runpod')
  await mkdir(dir, { recursive: true })
  for (const file of ['launch.mjs', 'provider.mjs'])
    await copyFile(new URL(file, import.meta.url), join(dir, file))
  await writeFile(join(root, '.env'), 'RUNPOD_API_KEY=fake-test-key')
  const mock = join(root, 'mock.mjs')
  await writeFile(mock, `
    globalThis.fetch = async (url, options) => {
      process.send({ method: options.method, body: options.body && JSON.parse(options.body) })
      if (options.method === 'POST') return Response.json(${JSON.stringify(problem)}, { status: ${status} })
      return Response.json(url.endsWith('/pods') ? {pods: []} : ${JSON.stringify(stock)})
    }
  `)
  const child = fork(join(dir, 'launch.mjs'), ['0.5', '--queue'], {
    cwd: root, silent: true, execArgv: ['--import', mock], env: {},
  })
  const calls = []
  let detail, log = ''
  child.on('message', message => message.detail ? detail = message.detail : calls.push(message))
  child.stderr.on('data', data => { log += data })
  const [code] = await once(child, 'close')
  assert.equal(code, 1)
  assert.ok(detail && log.includes(detail), log)
  assert.doesNotMatch(log + detail, /fake-test-key/)
  return { calls, detail }
}

test('launcher does not request a pod outside configured locations', async t => {
  const { calls, detail } = await launch(t, { ...card, dataCenters: [card.dataCenters[0]] }, {}, 400)
  assert.deepEqual(calls.map(c => c.method), ['GET', 'GET'])
  assert.match(detail, /No secure RTX 4090/)
})

test('stock can disappear after the check, with one bounded attempt and a safe Studio error', async t => {
  const { calls, detail } = await launch(t, card, { detail: 'No available machines. fake-test-key' }, 400)
  assert.deepEqual(calls.map(c => c.method), ['GET', 'GET', 'POST'])
  const body = calls.at(-1).body
  assert.deepEqual(body.dataCenterIds, ['EUR-IS-2'])
  assert.deepEqual(body.gpu, { id: 'NVIDIA GeForce RTX 4090', count: 1, minCudaVersion: '12.6' })
  assert.equal(body.cloud, 'SECURE')
  assert.ok(Date.parse(body.stopAt) > Date.now() && Date.parse(body.stopAt) <= Date.now() + 1800000)
  assert.match(detail, /HTTP 400.*No secure RTX 4090/)
})

test('other provider errors preserve the category and omit submitted values', async t => {
  for (const [status, message, expected] of [
    [400, 'invalid stopAt value', /stopAt/], [400, 'unknown', /HTTP 400.*settings/],
    [402, 'payment required', /balance/], [403, 'forbidden', /credentials/], [429, 'limited', /rate limit/],
  ]) {
    const { detail } = await launch(t, card, { detail: message + ' fake-test-key' }, status)
    assert.match(detail, expected)
  }
})
