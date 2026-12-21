import { existsSync, readFileSync as read, writeFileSync as write, mkdirSync } from 'node:fs'
import { randomBytes, createHash } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import { parseEnv } from 'node:util'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
process.chdir(fileURLToPath(new URL('../../', import.meta.url)))
process.umask(0o077)
const batch = process.env.FEWZEN_BATCH_POD === '1'
const voice = process.env.FEWZEN_MING_LIVE === '1'
const dir = voice ? '.fewzen-avatar/live-voice' : batch ? '.fewzen-avatar/cloud-queue' : '.fewzen-avatar/runpod'
mkdirSync(dir, { recursive: true })
const config = parseEnv(read('.env', 'utf8'))
const state = dir + '/state.json'
const { id, stopAt, pass } = JSON.parse(read(state))
if (!/^[a-z0-9]+$/.test(id)) throw Error('Invalid pod')
const url = 'https://' + id + '-8080.proxy.runpod.net'
async function api(path, body, method = body ? 'POST' : 'GET', retries = 0) {
  const res = await fetch('https://api.runpod.io/v2/pods/' + id + path, {
    method,
    headers: { Authorization: 'Bearer ' + config.RUNPOD_API_KEY, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
    redirect: 'error',
    signal: AbortSignal.timeout(40000),
  })
  if (res.status === 429 && retries < 5) {
    await sleep(5000 * (retries + 1))
    return api(path, body, method, retries + 1)
  }
  if ((batch || voice) && action === 'terminate' && !path && res.status === 404) return null
  if (!res.ok) throw Error('Runpod HTTP ' + res.status)
  return res.status === 204 ? null : res.json()
}
async function run(cmd, args = []) {
  const r = await api('/exec', { command: ['bash', '-c', cmd, 'upload', ...args], timeoutSeconds: 24 })
  if (r.timedOut || r.exitCode !== 0) throw Error('Command failed ' + r.stderr.slice(-250))
  return r.stdout
}
async function put(data, file) {
  const raw = data.toString('base64')
  const size = 880000
  const parts = Array.from({ length: Math.ceil(raw.length / size) }, (_, i) => i)
  const target = '/tmp/' + file
  async function send() {
    while (parts.length) {
      const i = parts.shift(),
        str = raw.slice(i * size, (i + 1) * size)
      const cmd = 'printf %s "$@" | base64 -d > ' + target + '.part' + String(i).padStart(4, '0')
      for (let tryNo = 0; ; tryNo++)
        try {
          await run(cmd, str.match(/.{1,4000}/g))
          break
        } catch (e) {
          if (tryNo >= 9) throw e
          await sleep(2000 + tryNo * 500)
        }
    }
  }
  await Promise.all(Array.from({ length: 2 }, send))
  const hash = createHash('sha256').update(data).digest('hex')
  await run(
    'set -e; cat ' +
      target +
      '.part* > ' +
      target +
      '; rm ' +
      target +
      '.part*; echo "' +
      hash +
      '  ' +
      target +
      '" | sha256sum -c -',
  )
  console.log('Verified', file, data.length)
}
const action = process.argv[2]
if (voice && !['install-voice', 'terminate', 'status', 'exec'].includes(action))
  throw Error('Unsupported voice operation')
if (action === 'install-voice' && voice) {
  const bundle = execFileSync('python3', ['fewzen/v3/pod_bundle.py'], {
    input: pass, maxBuffer: 8 * 1024 * 1024,
  })
  await put(bundle, 'voice.tgz')
  await run('set -e; umask 077; mkdir -p /tmp/voice; tar xzf /tmp/voice.tgz -C /tmp/voice; rm /tmp/voice.tgz; nohup bash /tmp/voice/pod_setup.sh </dev/null >/tmp/voice.log 2>&1 &')
}
if (action === 'exec') console.log(await run(process.argv[3]))
if (action === 'upload') {
  const pack = dir + '/assets.tgz'
  execFileSync('python3', ['fewzen/runpod/assets.py', pack])
  await put(read(pack), 'assets.tgz')
  await run('mkdir -p /tmp/app; tar xzf /tmp/assets.tgz -C /tmp/app; rm /tmp/assets.tgz')
}
if (action === 'code') {
  const pack = dir + '/code.tgz'
  execFileSync(
    'tar',
    [
      '-czf',
      pack,
      '-C',
      'fewzen',
      'runpod/app.py',
      'runpod/deepseek.py',
      'runpod/deepseek.sh',
      'runpod/jobs.py',
      'runpod/studio.py',
      'runpod/wide.py',
      'runpod/render.mjs',
      'runpod/index.html',
      ...(batch ? [] : ['runpod/engine.py']),
      'runpod/bridge.mjs',
      'v3/fewzen.mjs',
    ],
    { env: { ...process.env, COPYFILE_DISABLE: '1' } },
  )
  await put(read(pack), 'code.tgz')
  await run('cd /tmp/app && tar xzf /tmp/code.tgz && rm /tmp/code.tgz')
}
if (action === 'deepseek' || action === 'chat-key') {
  if (!batch) throw Error('Use the queue pod')
  const file = dir + '/deepseek.env'
  const key = existsSync(file)
    ? parseEnv(read(file, 'utf8')).OPENAI_API_KEY
    : 'sk-fewzen-' + randomBytes(32).toString('hex')
  if (!/^sk-fewzen-[a-f0-9]{64}$/.test(key)) throw Error('Invalid DeepSeek key')
  write(
    file,
    [
      'OPENAI_BASE_URL=' + url + '/v1',
      'OPENAI_API_KEY=' + key,
      'OPENAI_MODEL=qwen3-coder',
      'FEWZEN_LOCAL_BASE_URL=http://127.0.0.1:8791/v1',
      '',
    ].join('\n'),
    { mode: 0o600 },
  )
  await run('umask 077; mkdir -p /tmp/deepseek; printf %s "$1" > /tmp/deepseek/key', [key])
  if (action === 'deepseek')
    await run('nohup bash /tmp/app/runpod/deepseek.sh </dev/null >/tmp/llm-install.log 2>&1 &')
}
if (action === 'terminate') {
  const pod = await api('')
  if (!pod && batch) process.exit(0)
  if (pod.name !== (voice ? 'fewzen-ming-live-v1' : batch ? 'fewzen-queue-v1' : 'fewzen-matthew-live-1219')) throw Error('Wrong pod')
  await api('', undefined, 'DELETE')
  console.log('Terminated', id)
}
if (action === 'status') {
  const p = await api('')
  console.log(p.status, p.cost, p.dataCenterId, p.stopAt)
}
if (action === 'engine') {
  if (batch) throw Error('Queue pods only accept local Ming Tuned narration')
  await put(read('fewzen/runpod/engine.py'), 'engine.py')
  await run(
    "nohup bash -c 'cd /tmp; until test -s app/ref.txt; do sleep 2; done; cd app; python -u /tmp/engine.py' </dev/null >/tmp/engine.log 2>&1 &",
  )
}
if (action === 'serve') {
  await put(read('fewzen/v3/tap.mjs'), 'tap.mjs')
  await run(
    'umask 077; cd /tmp/app; mv /tmp/tap.mjs static/tap.mjs; printf "%s\\n" "$@" >/tmp/settings; if test -f /tmp/front.pid;then kill -KILL $(cat /tmp/front.pid) 2>/dev/null || true;sleep 1;fi; nohup python -u runpod/app.py </dev/null >/tmp/front.log 2>&1 & echo $! >/tmp/front.pid',
    [pass, url, stopAt],
  )
  write(
    dir + '/launch.html',
    '<!doctype html><title>Matthew on Runpod</title><meta name="referrer" content="no-referrer"><script>location.replace(' +
      JSON.stringify(url + '/#' + pass) +
      ')</script>',
    { mode: 0o600 },
  )
}
if (action === 'mcp') {
  const admin = randomBytes(32).toString('hex')
  await run('umask 077; printf "%s" "$1" > /tmp/admin', [admin])
  const res = await fetch(url + '/configure', {
    method: 'POST',
    redirect: 'error',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + admin },
    body: JSON.stringify({ key: config.FEWZEN_MCP_KEY }),
  })
  if (!res.ok) throw Error('Could not configure MCP: ' + res.status)
  console.log('Fewzen available:', (await res.json()).configured)
}

if (action === 'pro-trial') {
  const pack = dir + '/pro-trial.tgz'
  execFileSync('ffmpeg', [
    '-v',
    'error',
    '-y',
    '-i',
    'Polished business headshot in modern office-1.png',
    '-vf',
    'crop=1122:1122:0:134',
    '-frames:v',
    '1',
    '-q:v',
    '1',
    dir + '/portrait.jpg',
  ])
  execFileSync(
    'tar',
    [
      '-czf',
      pack,
      '--exclude=__pycache__',
      '-C',
      'fewzen/runpod',
      'studio.py',
      'prepare-studio.sh',
      '-C',
      '../avatar',
      'rooms.png',
      '-C',
      '../../' + dir,
      'portrait.jpg',
      '-C',
      '../../.fewzen-avatar/lab',
      'business-source.png',
      '-C',
      '../flash-mac',
      'flash_head',
      '-C',
      '../models',
      'modnet.onnx',
      '-C',
      '../flash-mac',
      'LICENSE',
    ],
    { env: { ...process.env, COPYFILE_DISABLE: '1' } },
  )
  await put(read(pack), 'pro-trial.tgz')
  await put(read('fewzen/lab/flashhead/weights.pins'), 'weights.pins')
  await run(
    'umask 077; mkdir -p /tmp/pro; cd /tmp/pro && tar xzf /tmp/pro-trial.tgz && mv /tmp/weights.pins . && (nohup bash prepare-studio.sh </dev/null >/tmp/studio-install.log 2>&1 &)',
  )
  console.log('Preparing neural models. GET /jobs will report wide=true when available.')
}
if (action === 'pro-result') {
  for (const file of process.argv.slice(3)) {
    if (!/^(take[0-9]+|control|recorded)\.(wav|mp4)$/.test(file)) throw Error('Invalid trial file')
    const src = '/tmp/pro/' + file
    const [bytes, hash] = (await run('stat -c%s ' + src + '; sha256sum ' + src)).trim().split(/\s+/)
    const chunks = []
    for (let i = 0; i < Number(bytes); i += 180000) {
      const data = await run(
        'dd if=' + src + ' bs=180000 skip=' + i / 180000 + ' count=1 status=none | base64 -w0',
      )
      chunks.push(Buffer.from(data, 'base64'))
      if (chunks.at(-1).length !== Math.min(180000, bytes - i))
        throw Error('Short read ' + chunks.at(-1).length)
    }
    const out = Buffer.concat(chunks)
    if (createHash('sha256').update(out).digest('hex') !== hash) throw Error('Invalid result')
    write(dir + '/' + file, out)
    console.log(file, out.length)
  }
}
