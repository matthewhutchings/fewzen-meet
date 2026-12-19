import { fileURLToPath } from 'node:url'
import { existsSync } from 'node:fs'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
const execute = promisify(execFile)

// Face and upper torso squares calibrated on the 550px contact sheet.
export const shots = [
  ['podcast', 'host', 95, 0, 292],
  ['podcast', 'direct', 124, 0, 308],
  ['executive', 'desk', 211, 0, 248],
  ['executive', 'conversation', 198, 0, 308],
  ['interview', 'chair', 304, 5, 222],
  ['interview', 'profile', 195, 0, 308],
  ['presenter', 'standing', 292, 7, 188],
  ['presenter', 'close', 130, 0, 308],
  ['studio', 'main', 9, 2, 306],
  ['casual', 'main', 133, 0, 242],
].map(([scene, angle, ...coords], i, rows) => {
  const key = scene + (rows[i - 1]?.[0] === scene ? '-b' : '')
  const file = fileURLToPath(new URL('../../.fewzen-avatar/scenes/matthew/' + key + '.png', import.meta.url))
  const pixels = (values) => values.map((v) => Math.round((v * 1672) / 550))
  const originalCrop = pixels(coords)
  const upperBody = { presenter: 232, executive: 183, interview: 241 }[key]
  return {
    scene,
    angle,
    key,
    file,
    originalCrop,
    crop: originalCrop,
    bodyCrop: upperBody === undefined ? undefined : pixels([upperBody, 0, 308]),
  }
})
export function catalogue() {
  return shots.map(({ scene, angle, key, file, bodyCrop }) => ({
    scene,
    angle,
    key,
    available: existsSync(file),
    upperBody: !!bodyCrop,
    preview: '/v1/scenes/' + key + '.jpg',
  }))
}
export async function jpeg(shot, preview = false) {
  const filter = preview
    ? 'scale=480:-2'
    : 'crop=' + [shot.crop[2], shot.crop[2], ...shot.crop.slice(0, 2)].join(':') + ',scale=640:640'
  const { stdout } = await execute(
    'ffmpeg',
    ['-v', 'error', '-i', shot.file, '-vf', filter, '-q:v', '2', '-f', 'image2pipe', '-vcodec', 'mjpeg', '-'],
    { encoding: 'buffer' },
  )
  return stdout
}

// All boundaries are on the 25 fps speech clock. Prefer line breaks, then
// the quietest 120 ms near the target. Never render the same audio twice.
export function shotPlan(frames, timing, readWindow) {
  const breaks = timing.slice(1).map((r, i) => Math.round((r.reply + timing[i].end) * 12.5))
  const plan = []
  for (let start = 0; start < frames;) {
    let end = frames
    if (frames - start >= 125) {
      const target = start + Math.min(200, Math.floor((frames - start) / 2))
      const lo = start + 60,
        hi = Math.min(start + 300, frames - 50)
      end = breaks
        .filter((x) => x >= lo && x <= hi)
        .sort((a, b) => Math.abs(a - target) - Math.abs(b - target))[0]
      if (!end) {
        let best = Infinity
        const first = Math.max(lo, target - 60),
          last = Math.min(hi, target + 60)
        const offset = first * 640 - 960
        const pcm = readWindow(offset * 2, (last * 640 + 960) * 2)
        for (let f = first; f <= last; f++) {
          let energy = 0
          for (let i = f * 640 - 960; i < f * 640 + 960; i += 4)
            energy += Math.abs(pcm.readInt16LE(2 * (i - offset)))
          const score = energy / 480 + Math.abs(target - f) * 2
          if (score < best) {
            end = f
            best = score
          }
        }
      }
    }
    plan.push({ start, end })
    start = end
  }
  return plan
}
