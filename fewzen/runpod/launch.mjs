// Run from the meetings repository. Never copy .env to the pod.
import { execFileSync } from 'node:child_process'
import { placement, provider, ProviderError, rateLimit } from './provider.mjs'
import { randomBytes } from 'node:crypto'
import { readFileSync, writeFileSync, existsSync, mkdirSync, rmSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
process.chdir(fileURLToPath(new URL('../../', import.meta.url)))
process.umask(0o077)
const batch = process.argv.includes('--queue')
const voice = process.argv.includes('--live-voice')
if (!batch && !voice) throw Error('Legacy live speech is disabled. Use Matthew Live with Ming Tuned.')
if (voice && (batch || process.argv[2] !== '0.5')) throw Error('Live speech is limited to 30 minutes')
if (voice) process.env.FEWZEN_MING_LIVE = '1'
else {
  delete process.env.FEWZEN_MING_LIVE
  process.env.FEWZEN_BATCH_POD = '1'
}
const dir = voice ? '.fewzen-avatar/live-voice' : '.fewzen-avatar/cloud-queue',
  state = dir + '/state.json'
mkdirSync(dir, { recursive: true })
const hours = Number(process.argv[2] || 2)
if (!(hours >= 0.5 && hours <= 2)) throw Error('Select between 0.5 and 2 hours')
async function allocate() {
  const call = provider()
  const name = voice ? 'fewzen-ming-live-v1' : 'fewzen-queue-v1'
  if (existsSync(state)) {
    const { id } = JSON.parse(readFileSync(state))
    if (!/^[a-z0-9]+$/.test(id)) throw new ProviderError('Invalid local RunPod state.')
    const old = await call('pods/' + id)
    if (old?.status === 'EXITED' && old.name === name) {
      await call('pods/' + id, undefined, 'DELETE')
    } else if (old) throw new ProviderError('Existing pod found. Check its status before starting another.')
    rmSync(state, { force: true })
  }
  if ((await call('pods')).pods.some((p) => p.name === name))
    throw new ProviderError('RunPod already has a worker with this name. Check existing pods.')
  const { config } = await placement(call)
  const stopAt = new Date(Date.now() + hours * 3600000).toISOString()
  const pod = await call('pods', {
    name,
    ...config,
    image: 'pytorch/pytorch:2.7.1-cuda12.6-cudnn9-runtime',
    disk: 55,
    ports: ['8080/http'],
    env: { NVIDIA_DRIVER_CAPABILITIES: 'all' },
    startJupyter: false,
    startSsh: false,
    entrypoint: ['/bin/bash', '-c'],
    cmd: ['sleep ' + Math.ceil(hours * 3600)],
    stopAt,
  })
  if (!pod?.id) throw new ProviderError('No pod ID returned. Check active RunPod instances before retrying.')
  return { pod, stopAt }
}

const { pod, stopAt } = await allocate().catch(err => {
  const detail = err instanceof ProviderError ? err.message : 'Could not confirm allocation. Check RunPod before retrying.'
  console.error(new Date().toISOString(), detail)
  if (process.connected) process.send({ detail })
  process.exitCode = 1
  return {}
})
if (pod) await install()

async function install() {
  writeFileSync(
    state,
    JSON.stringify({
      id: pod.id,
      stopAt,
      keepWarm: batch && process.argv.includes('--keep-warm'),
      pass: randomBytes(32).toString('hex'),
    }),
  )
  console.log('Allocated', pod.id, 'USD/hr', pod.cost, 'automatic stop', stopAt)
  const run = (...args) =>
    execFileSync(process.execPath, ['fewzen/runpod/control.mjs', ...args], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    })
  async function waitFor(cmd, timeout = 360000) {
    const until = Date.now() + timeout
    while (Date.now() < until) {
      try {
        if (run('exec', cmd).includes('READY')) return
      } catch {}
      await sleep(5000)
    }
    throw Error('Timed out waiting for ' + cmd)
  }
  try {
    if (!Number.isFinite(pod.cost) || pod.cost <= 0 || pod.cost > rateLimit || !pod.stopAt) throw Error('Unconfirmed price or time limit')
    if (!(Date.parse(pod.stopAt) <= Date.parse(stopAt)))
      throw Error('RunPod did not confirm the requested deadline')
    await waitFor('nvidia-smi >/dev/null && echo READY')
    if (voice) {
      run('install-voice')
      await waitFor('test -f /tmp/voice/ready && echo READY', 480000)
      console.log('Ming Tuned ready')
    } else {
      const setup = readFileSync('fewzen/runpod/setup.sh', 'utf8')
      run(
        'exec',
        'touch /tmp/batch; ' +
          "cat >/tmp/setup <<'END'\n" +
          setup +
          '\nEND\nnohup bash /tmp/setup </dev/null >/tmp/setup.log 2>&1 &',
      )
      console.log('Installing models and transferring assets')
      run('upload')
      run('code')
      run('pro-trial')
      if (existsSync(dir + '/deepseek.env')) run('deepseek')
      await waitFor("grep -q '^DONE' /tmp/setup.log && echo READY", 600000)
      run('serve')
      await waitFor("grep -q 'Renderer ANGLE (NVIDIA' /tmp/front.log && echo READY", 240000)
      await waitFor('test -f /tmp/pro/ready && echo READY', 600000)
      console.log('Open ' + dir + '/launch.html')
    }
  } catch (e) {
    console.error('Deployment failed. Cleaning up this trial.', e.message.slice(0, 150))
    run('terminate')
    rmSync(state, { force: true })
    process.exitCode = 1
  }
}
