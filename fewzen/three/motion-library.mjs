import { existsSync, readdirSync, readFileSync } from 'node:fs'
const folder = new URL('../../.fewzen-avatar/three-test/gestures/', import.meta.url)

// Local operator imports only. Never accept a client-supplied path or URL.
export function motionClips() {
  if (!existsSync(folder)) return []
  return readdirSync(folder, { withFileTypes: true })
    .filter(
      (entry) =>
        entry.isFile() && /^[a-z][a-z0-9-]{0,47}\.json$/.test(entry.name) && entry.name !== 'none.json',
    )
    .map((entry) => entry.name.slice(0, -5))
    .sort()
}

export function motionTrack(name) {
  if (!name || name === 'none') return null
  if (!motionClips().includes(name)) throw Error('Unknown capture')
  const track = JSON.parse(readFileSync(new URL(name + '.json', folder), 'utf8'))
  if (
    track.fps !== 30 ||
    !Array.isArray(track.frames) ||
    track.frames.length < 30 ||
    track.frames.length > 1800 ||
    !track.frames.every(
      (row) =>
        Array.isArray(row) &&
        row.length === 5 &&
        row.every((v, i) => Number.isFinite(v) && Math.abs(v) <= (i < 3 ? 0.25 : 1)),
    )
  ) {
    throw Error('Invalid local capture')
  }
  return track
}
