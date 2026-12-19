// Use the private session credential, never the Runpod account key.
import { readFileSync, mkdirSync, createWriteStream } from 'node:fs'
import { pipeline } from 'node:stream/promises'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
const root = fileURLToPath(new URL('../../.fewzen-avatar/runpod/', import.meta.url))
const { id, pass } = JSON.parse(readFileSync(join(root, 'state.json')))
if (!/^[a-z0-9]+$/.test(id) || !pass) throw Error('Invalid cloud session')
const endpoint = 'https://' + id + '-8080.proxy.runpod.net/jobs'
const [command = 'list', arg] = process.argv.slice(2)
async function request(path = '', method = 'GET', body) {
  const res = await fetch(endpoint + path, {
    method,
    redirect: 'error',
    headers: { Authorization: 'Bearer ' + pass, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  if (!res.ok)
    throw Error('Queue HTTP ' + res.status + ' ' + ((await res.json().catch(() => null))?.detail || ''))
  return res
}
if (command === 'url') console.log(endpoint)
else if (command === 'list') console.log(JSON.stringify(await (await request()).json(), null, 2))
else if (['video', 'voice', 'studio', 'wide'].includes(command)) {
  const text = arg === '-' ? readFileSync(0, 'utf8') : arg
  if (!text?.trim()) throw Error('Supply a script or use - to read stdin')
  console.log(
    (
      await (
        await request('', 'POST', {
          text,
          video: command !== 'voice',
          profile: ['studio', 'wide'].includes(command) ? command : 'classic',
        })
      ).json()
    ).id,
  )
} else if (command === 'download' && /^[a-f0-9]{32}$/.test(arg)) {
  const job = (await (await request()).json()).jobs.find((j) => j.id === arg)
  if (job?.status !== 'Ready') throw Error(job?.status || 'Unknown job')
  const dir = join(root, arg)
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  for (const file of job.files) {
    if (!['Matthew.wav', 'Matthew.mp4', 'Matthew.srt', 'cover.jpg'].includes(file))
      throw Error('Unknown file')
    const response = await request('/' + arg + '/' + file)
    await pipeline(response.body, createWriteStream(join(dir, file), { mode: 0o600 }))
  }
  console.log(dir)
} else throw Error('Expected url, list, video TEXT, studio TEXT, wide TEXT, voice TEXT, or download ID')
