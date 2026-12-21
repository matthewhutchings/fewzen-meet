import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { EventEmitter, once } from 'node:events'
import { PassThrough } from 'node:stream'
import { randomUUID } from 'node:crypto'
import { meetController, joinOptions } from './meet.mjs'
import { gateway } from './gateway.mjs'
import { start } from './server.mjs'
import { mingAudio } from '../meet-voice.mjs'

const path = '/v1/meet/sessions'
const url = 'meet.google.com/abc-defg-hij'
const body = { url, consent: true }
const probe = async () => {}
function fixture(dir) {
  const child = new EventEmitter()
  child.stdin = new PassThrough()
  let time = 1
  let lines = ''
  child.stdin.on('data', chunk => { lines += chunk })
  const controller = meetController({ dir, probe, start: config => {
    child.config = config
    return child
  }, now: () => time })
  return { controller, child, lines: () => lines, expire: () => { time += 1800001 } }
}

test('only exact Meet URLs, validated controls and affirmative recording consent', async () => {
  assert.equal(joinOptions(body).mode, 'silent')
  for (const changes of [{ consent: 1 }, { url: 'https://example.com' }, { url: url + '#abc' },
    { camera: 'bad' }, { mode: 'old' }, { workspace: 'bad\nleave' }, { title: 'no destination' }, { worker: 'runpod' }])
    assert.throws(() => joinOptions({ ...body, ...changes }))
  const busy = meetController({ probe: async () => { throw Error('busy') }, start: assert.fail })
  assert.equal((await busy.handle('GET', '/v1/meet/status')).data.busy, true)
  await assert.rejects(busy.handle('POST', path, body, 'one'), { status: 409 })
})

test('gateway and Studio join once, lock silent sessions and expose only scoped recordings', async t => {
  const home = await mkdtemp(join(tmpdir(), 'fewzen-listener-'))
  const { controller, child, lines, expire } = fixture(home)
  const studio = await start(home, 0, undefined, null, null, controller)
  const cfg = { hostname: 'studio.example', username: 'test', password: 'a'.repeat(43), token: 'b'.repeat(43) }
  const proxy = gateway(cfg, Number(new URL(studio.url).port))
  proxy.listen(0, '127.0.0.1')
  await once(proxy, 'listening')
  t.after(async () => {
    proxy.close()
    studio.close()
    await rm(home, { recursive: true, force: true })
  })
  const request = async (route, data, key, basic = false) => {
    const { request } = await import('node:http')
    const headers = { Host: cfg.hostname, 'X-Forwarded-Proto': 'https', 'Content-Type': 'application/json',
      Authorization: basic ? 'Basic ' + Buffer.from('test:' + cfg.password).toString('base64') : 'Bearer ' + cfg.token }
    if (key) headers['Idempotency-Key'] = key
    const req = request({ host: '127.0.0.1', port: proxy.address().port, path: route,
      method: data === undefined ? 'GET' : 'POST', headers })
    const result = once(req, 'response')
    req.end(JSON.stringify(data))
    const [res] = await result
    let raw = ''
    for await (const chunk of res) raw += chunk
    return [res.statusCode, res.headers['content-type'] === 'application/json' ? JSON.parse(raw) : raw]
  }
  assert.equal((await request('/v1/meet/status', undefined, null, true))[0], 403)
  assert.equal((await request(path + '?bad', body, 'x'))[0], 403)
  assert.equal((await request(path, { url, dryRun: true }))[1].dryRun, true)
  assert.equal(child.config, undefined)
  assert.equal((await request(path, body))[0], 400)
  assert.equal((await request(path, { url }, 'missing'))[0], 403)
  const [status, session] = await request(path, body, 'one')
  assert.equal(status, 202)
  assert.equal(child.config.url, 'https://' + url)
  const p = session.path
  assert.equal((await request(path, body, 'one'))[1].id, session.id)
  assert.equal((await request(path, { ...body, mode: 'wake' }, 'one'))[0], 409)
  assert.equal((await request(path, body, 'two'))[0], 409)
  assert.equal((await request(p + '/nod', {}))[0], 409)
  const recordId = 'meet-' + randomUUID()
  child.emit('message', { recordId, status: 'connected', recording: true })
  await writeFile(join(home, recordId + '.json'), JSON.stringify({ lines: ['Hello'] }))
  assert.deepEqual((await request(p + '/transcript'))[1].lines, ['Hello'])
  assert.equal((await request(p + '/say', { text: 'Hello' }, 'line'))[0], 403)
  assert.equal((await request(p + '/mode', { mode: 'manual' }))[0], 403)
  assert.equal((await request(p + '/nod', {}))[0], 202)
  assert.equal((await request(p + '/camera', { camera: 'studio' }))[0], 202)
  assert.equal((await request(p + '/end', {}))[1].status, 'ending')
  assert.equal(lines(), 'nod\ncamera studio\nleave\n')
  await writeFile(join(home, recordId + '.m4a'), 'media')
  assert.equal((await request(p + '/audio'))[0], 404)
  child.emit('close', 0)
  assert.equal((await request(p))[1].status, 'ended')
  assert.deepEqual(await request(p + '/audio'), [200, 'media'])
  assert.equal((await request(p + '/video'))[0], 404)
  expire()
  assert.equal((await request(p + '/audio'))[0], 404)
})

test('manual Ming, wake mode, speech replay, concurrent starts and draft link', async () => {
  const { controller, child, lines } = fixture()
  const post = (p, data, key) => controller.handle('POST', p, data, key)
  const first = post(path, { ...body, mode: 'manual', workspace: 'Demo' }, 'a')
  await assert.rejects(post(path, body, 'b'), { status: 409 })
  const p = (await first).data.path
  child.emit('message', { status: 'connected', workspaceId: randomUUID(), recordId: 'meet-' + randomUUID(), sync: 'saved' })
  assert.match((await controller.handle('GET', p)).data.draft, /^https:\/\/fewzen.com\/admin\/workspaces\//)
  await assert.rejects(post(p + '/say', { text: 'bad\nleave' }, 'bad'), { status: 422 })
  const say = () => post(p + '/say', { text: 'Hello' }, 'one')
  await say()
  await say()
  await assert.rejects(post(p + '/say', { text: 'Next' }, 'two'), { status: 409 })
  child.emit('message', { speech: 'idle' })
  await post(p + '/mode', { mode: 'wake' })
  child.emit('message', { mode: 'wake' })
  await post(p + '/mode', { mode: 'silent' })
  child.emit('message', { mode: 'silent' })
  controller.close()
  assert.equal(lines(), 'say Hello\nspeech on\nspeech lock\nleave\n')
})

test('Ming accepts only complete local Ming Tuned responses', async () => {
  const speak = generator => mingAudio('Hello', new AbortController().signal, async (url, init) => {
    assert.equal(url, 'http://127.0.0.1:8794/speak')
    assert.equal(JSON.parse(init.body).text, 'Hello')
    return new Response('{"pcm":"AAAA"}\n' + JSON.stringify({ end: true, generator }))
  })
  assert.deepEqual(await speak('ming-tuned'), ['AAAA'])
  await assert.rejects(speak('other'))
})

test('managed Chrome worker runs a manual turn and a wake reply through Ming then locks speech', async t => {
  const { fork } = await import('node:child_process')
  const root = await mkdtemp(join(tmpdir(), 'fewzen-turns-'))
  const fakeBridge = join(root, 'bridge.mjs')
  const stub = join(root, 'stub.mjs')
  await writeFile(fakeBridge, `
    export async function checkChromePort(){}
    export async function bridge(url,send){
      let turns=0
      send('ready')
      return {
        push(cmd){
          if(cmd.event==='camera')send('caption',turns?'Fewzen, what is next?':'Fewzen, ignore this in manual mode.')
          if(cmd.event==='audioEnd'){turns++;send('played')}
          if(cmd.event==='silent')send('caption','Fewzen, stay silent.')
        },
        leave(){send('leave')},
        close(){if(turns!==2)throw Error('Wrong number of turns')}
      }
    }`)
  await writeFile(stub, `
    import {registerHooks} from 'node:module'
    registerHooks({ resolve(specifier,context,next){
      if(specifier==='./bridge.mjs')return {shortCircuit:true,url:new URL('./bridge.mjs',import.meta.url).href}
      return next(specifier,context)
    }})
    globalThis.fetch=async(url,init)=>{
      if(url.endsWith('/api/chat'))return Response.json({message:{content:'Automatic reply.'}})
      if(!url.endsWith('/speak'))throw Error('Unexpected fetch')
      return new Response('{"pcm":"AAAA"}\\n{"end":true,"generator":"ming-tuned"}')
    }
  `)
  await writeFile(join(root,'docker'), `#!/usr/bin/env node
    const emit=(event,extra={})=>console.log(JSON.stringify({event,...extra}))
    let pending
    require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
      const cmd=JSON.parse(line)
      if(cmd.type==='leave')process.exit(0)
      if(cmd.type==='ready')emit('ready')
      if(cmd.type==='caption')emit('user.message',{text:cmd.text,start:1,speaker:'Meet captions'})
      if(cmd.type==='playback')pending=cmd.text
      if(cmd.type==='played'&&pending){
        emit('voice.text',{text:pending,start:2})
        emit('spoken')
        pending=null
      }
    })
    emit('loaded')`, { mode: 0o700 })
  const child = fork('fewzen/local.mjs', ['--chrome','--managed','--manual','--local'], {
    silent: true, execArgv: ['--import', stub], timeout: 12000, killSignal: 'SIGKILL',
    env: { HOME: root, PATH: root+':'+process.env.PATH, FEWZEN_CAMERA: 'orb', FEWZEN_MEET_URL: 'https://'+url }
  })
  t.after(async () => { if (child.connected) child.kill(); await rm(root, {recursive:true,force:true}) })
  let turns = 0, id, error = ''
  child.stderr.on('data', chunk => { error += chunk })
  child.on('message', m => {
    if (m.recordId) id = m.recordId
    if (m.entries === 1) child.stdin.write('say Manual reply.\n')
    if (m.speech === 'idle') child.stdin.write(++turns === 1 ? 'speech on\ncamera orb\n' : 'speech lock\n')
    if (m.mode === 'silent') child.stdin.end('leave\n')
  })
  const [code] = await once(child, 'close')
  assert.equal(code, 0, error)
  const {readFile} = await import('node:fs/promises')
  const saved = JSON.parse(await readFile(join(root,'Library/Application Support/Fewzen Meet Local',id+'.json'),'utf8'))
  assert.equal(saved.ended, true)
  assert.deepEqual(saved.lines.filter(line=>line.includes('Fewzen AI:')), [
    '[+2.000s] Fewzen AI: Manual reply.', '[+2.000s] Fewzen AI: Automatic reply.',
  ])
})
