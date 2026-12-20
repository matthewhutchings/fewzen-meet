import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { join, resolve } from 'node:path'
import { access, mkdtemp, rename, rm } from 'node:fs/promises'

const execute = promisify(execFile)
const home = resolve('.fewzen-avatar/scene-video')

// FastWan's VAE works on a 32-pixel grid. Trim the small border after decoding.
export function scenePlan({ width, height, fps, seconds }) {
  const round = (x) => Math.ceil(x / 32) * 32
  const count = fps * seconds
  return { width: round(width), height: round(height), count, frames: count + 1 }
}

export async function verifyScene(file, spec) {
  const probe = await execute('ffprobe', ['-v', 'error', '-show_streams', '-of', 'json', file])
  const streams = JSON.parse(probe.stdout).streams
  const [v] = streams
  const { count } = scenePlan(spec)
  if (streams.length !== 1 || v.codec_name !== 'h264' || v.width !== spec.width || v.height !== spec.height ||
      +v.nb_frames !== count || v.avg_frame_rate !== spec.fps + '/1' || Math.abs(+v.duration - spec.seconds) > 0.001)
    throw Error('Incorrect scene video dimensions, duration or frame rate')
  const { stdout } = await execute('ffmpeg', [
    '-v', 'error', '-xerror', '-nostdin', '-i', file, '-vf', 'scale=64:36:flags=area,format=gray',
    '-f', 'rawvideo', '-',
  ], { encoding: 'buffer' })
  const size = 64 * 36
  if (stdout.length !== count * size) throw Error('Incomplete scene video')
  let motion = 0
  for (let offset = 0; offset < stdout.length; offset += size) {
    const frame = stdout.subarray(offset, offset + size)
    if (Math.max(...frame) - Math.min(...frame) < 3) throw Error('Blank frame in scene video')
    if (offset)
      for (let i = 0; i < size; i++) motion += Math.abs(frame[i] - stdout[offset + i - size])
  }
  if (motion / ((count - 1) * size) < 0.05) throw Error('Scene video has no visible movement')
}

export async function renderScene(job, { path, run, update, stage, portrait }) {
  if (job.worker !== 'local' || job.mode !== 'video') throw Error('Scene videos run on this Mac only')
  await access(join(home, '.ready')).catch(() => {
    throw Error('Install FastWan with bash fewzen/generation/setup-scene-video.sh')
  })
  const spec = job.sceneVideo
  const { width, height, frames, count } = scenePlan(spec)
  const matthew = spec.subject === 'matthew'
  const source = job.referenceFile ? resolve(path('../..'), job.referenceFile) : matthew ? path('portrait.png') : null
  if (matthew) await stage('portrait', portrait)
  update('Loading local video model', matthew ? 34 : 5)
  const work = await mkdtemp(path('.motion-'))
  try {
    const python = join(home, 'venv/bin/python')
    const codec = 'fewzen/generation/scene_vae.py'
    if (source) {
      update('Preparing opening frame', matthew ? 36 : 10)
      await run(python, ['-u', codec, 'encode', work, source, String(width), String(height)])
    }
    const pattern = join(work, 'frame_%04d.png')
    const prompt = job.prompt.replace(/\s+/g, ' ')
    const inputs = {
      model_path: join(home, 'fastwan.gguf'), vae_path: join(home, 'vae.safetensors'),
      text_path: join(home, 't5.gguf'), output_path: join(work, 'motion.npy'),
      prompt: (matthew ? 'Continuous shot of the same man. ' : 'Continuous shot. ') + prompt,
      width, height, frames, seed: spec.seed,
      ...(source ? { use_image: true, first_frame_path: join(work, 'start.npy') } : {}),
    }
    await run(join(home, 'sd-cli'), [
      '-M', 'dgl', '--script', 'fewzen/generation/scene-video.dgl', '--mmap', '--autodl', 'off',
      ...Object.entries(inputs).flatMap(([key, value]) => ['--dgl-arg', key + '=' + value]),
    ], (line) => {
      if (line.includes('sampling started:')) update('Generating motion', matthew ? 45 : 16)
    })
    update('Decoding video frames', 55)
    await run(python, ['-u', codec, 'decode', work], (line) => {
      const decoded = line.match(/^Decoded (\d+)\/(\d+)$/)
      if (decoded) update('Decoding video frames', 55 + Math.round(31 * decoded[1] / decoded[2]))
    })
    update('Encoding scene', 88)
    const movie = join(work, 'scene.mp4')
    await run('ffmpeg', [
      '-nostdin', '-v', 'error', '-framerate', String(spec.fps), '-start_number', '0', '-i', pattern,
      '-frames:v', String(count), '-vf', 'crop=' + spec.width + ':' + spec.height + ',setsar=1',
      '-an', '-c:v', 'libx264', '-preset', 'fast', '-crf', '14', '-pix_fmt', 'yuv420p',
      '-movflags', '+faststart', movie,
    ])
    update('Checking scene frames', 94)
    await verifyScene(movie, spec)
    await rename(movie, path('scene.mp4'))
    await run('ffmpeg', ['-nostdin', '-y', '-v', 'error', '-i', path('scene.mp4'),
      '-frames:v', '1', '-vf', 'scale=480:480:force_original_aspect_ratio=decrease', '-q:v', '2', path('preview.jpg')])
  } finally {
    await rm(work, { recursive: true, force: true })
  }
  return {
    video: 'scene.mp4', thumbnail: 'preview.jpg',
    ...(matthew ? { still: 'portrait.png' } : {}),
  }
}
