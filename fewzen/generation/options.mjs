import { choices, emotions, cues, filmSettings, catalogue } from '../lab/film.mjs'
const base = {
  portrait: 'business',
  engine: 'detail',
  mouth: 'restrained',
  voice: 'matthew',
  language: 'en',
}
export const presets = Object.fromEntries(
  Object.entries({
    business: {},
    studio: { portrait: 'studio' },
    relaxed: { portrait: 'relaxed' },
    preview: { engine: 'live' },
    spanish: { language: 'es' },
    italian: { language: 'it' },
    sales: { emotion: 'confidence' },
    welcome: { expression: 'smile' },
  }).map(([name, value]) => ['matthew-' + name, { ...base, ...value, version: 1 }]),
)
export const capabilities = {
  ...choices,
  language: ['en', 'es', 'it'],
  emotion: emotions,
  cue: cues,
  expression: ['neutral', 'thinking', 'looking', 'smile'],
  mode: ['video', 'audio', 'script'],
  camera: ['both', 'edited', 'fixed'],
  priority: ['normal', 'high', 'low'],
  pace: [0.8, 1.2],
  pause: [160, 2400],
  maxLines: 30,
  maxCharacters: 210,
  resolution: '1080p',
  fps: 30,
  defaults: base,
  requiresMatthew: ['es', 'it'],
  presets,
}
export function check(ok, message, status = 422) {
  if (!ok) throw Object.assign(Error(message), { status })
}
export function keys(obj, allowed) {
  check(obj && typeof obj === 'object' && !Array.isArray(obj), 'Expected a JSON object')
  for (const k of Object.keys(obj)) check(allowed.includes(k), 'Unknown field ' + k)
}
const str = (s, n) => typeof s === 'string' && s.trim() && s.length <= n && !s.includes('\0')
function pick(key, value) {
  check(capabilities[key].includes(value), 'Choose ' + key + ' from ' + capabilities[key].join(', '))
  return value
}
export function resolveJob(input) {
  keys(input, [
    'title',
    'preset',
    'text',
    'lines',
    'brief',
    'voice',
    'portrait',
    'mouth',
    'engine',
    'avatar',
    'pronunciation',
    'source',
    'language',
    'mode',
    'output',
    'priority',
    'reference',
    'room',
    'scheduledAt',
    'webhook',
  ])
  const p = input.preset ?? 'matthew-business'
  check(typeof p === 'string' && Object.hasOwn(presets, p), 'Unknown preset')
  const preset = presets[p]
  const avatar = input.avatar ?? {}
  keys(avatar, ['portrait', 'mouth', 'engine'])
  const v = typeof input.voice === 'string' ? { name: input.voice } : (input.voice ?? {})
  keys(v, ['name', 'language', 'pronunciation'])
  const voice = v.name ?? preset.voice
  const language = pick('language', v.language ?? input.language ?? preset.language)
  check(language === 'en' || voice === 'matthew', 'Spanish and Italian require Matthew')
  const pronunciation = v.pronunciation ?? input.pronunciation ?? { Fewzen: 'Few-zen' }
  check(
    pronunciation &&
      typeof pronunciation === 'object' &&
      !Array.isArray(pronunciation) &&
      Object.keys(pronunciation).length <= 40 &&
      Object.entries(pronunciation).every(([k, s]) => str(k, 60) && str(s, 80)),
    'Check pronunciations',
  )
  const title = input.title ?? 'Untitled film'
  check(str(title, 160), 'Check title')
  let script
  try {
    script = filmSettings(
      { title, language, pronunciation },
      { ...avatar, voice },
      { ...preset, ...input, voice },
    )
    if (input.source) script.source = catalogue(input.source)
  } catch (e) {
    check(false, e.message)
  }
  check(
    ['text', 'lines', 'brief'].filter((k) => k in input).length === 1,
    'Supply exactly one of text, lines or brief',
  )
  if ('brief' in input) {
    check(str(input.brief, 1200) && language === 'en', 'Use a short English brief')
  } else {
    let lines = input.lines
    if ('text' in input) {
      check(str(input.text, 6500), 'Supply spoken text')
      lines = input.text
        .trim()
        .split(/\n+|(?<=[.!?])\s+/)
        .filter((s) => s.trim())
        .map((line) => ({ line: line.trim() }))
    }
    check(Array.isArray(lines) && lines.length >= 1 && lines.length <= 30, 'Use 1–30 lines')
    script.lines = lines.map((item, i) => {
      keys(item, ['line', 'cue', 'pace', 'pause', 'seed', 'emotion', 'expression', 'services'])
      const row = { cue: 'explain', pause: 650, pace: 1, services: [], ...item }
      if (!i && preset.emotion) row.emotion ??= preset.emotion
      if (i === lines.length - 1 && preset.expression) row.expression ??= preset.expression
      for (const k of ['cue', 'emotion', 'expression']) if (k in row) pick(k, row[k])
      check(
        str(row.line, 210) &&
          !/[\r\n]/.test(row.line) &&
          typeof row.pace === 'number' &&
          row.pace >= 0.8 &&
          row.pace <= 1.2 &&
          Number.isInteger(row.pause) &&
          row.pause >= 160 &&
          row.pause <= 2400 &&
          (!('seed' in row) || (Number.isInteger(row.seed) && row.seed >= 0 && row.seed < 2 ** 32)) &&
          Array.isArray(row.services) &&
          row.services.every((id) => script.source?.services.some((s) => s.id === id)),
        'Check text, pace, pause, seed or references on line ' + (i + 1),
      )
      let spoken = row.line
      for (const [key, value] of Object.entries(pronunciation)) {
        spoken = spoken.replace(
          new RegExp('\\b' + key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\b', 'giu'),
          () => value,
        )
        check(spoken.length <= 600, 'Pronunciation expansion too long')
      }
      return row
    })
  }
  let output = input.output ?? {}
  if (Array.isArray(output)) {
    check(
      output.length &&
        output.every((s) => ['video', 'audio', 'transcript', 'captions', 'review', 'script'].includes(s)),
      'Unknown output',
    )
    output = {
      mode: output.some((s) => ['video', 'review'].includes(s))
        ? 'video'
        : output.some((s) => ['audio', 'captions'].includes(s))
          ? 'audio'
          : 'script',
    }
  }
  keys(output, ['mode', 'camera', 'resolution', 'fps', 'audio', 'captions', 'review'])
  const mode = pick('mode', input.mode ?? output.mode ?? 'video')
  const camera = pick('camera', output.camera ?? 'both')
  check(
    (output.resolution ?? '1080p') === '1080p' && (output.fps ?? 30) === 30,
    'Video supports 1080p at 30 fps',
  )
  for (const k of ['audio', 'review', 'captions'])
    if (k in output) check(typeof output[k] === 'boolean', 'Use boolean ' + k)
  check(
    !output.review || (camera === 'both' && mode === 'video' && output.audio !== false),
    'Review requires both cameras and audio',
  )
  check(
    input.room === undefined ||
      (/^room_[a-f0-9]{24}$/.test(input.room) &&
        typeof input.room === 'string' &&
        camera !== 'fixed' &&
        mode === 'video'),
    'Supply a room asset ID for edited video',
  )
  check(input.reference === undefined || str(input.reference, 180), 'Check reference')
  const at =
    input.scheduledAt === undefined
      ? 0
      : typeof input.scheduledAt === 'string'
        ? Date.parse(input.scheduledAt)
        : NaN
  check(Number.isFinite(at), 'Invalid scheduledAt')
  return {
    script,
    brief: input.brief,
    preset: p,
    version: preset.version,
    mode,
    camera,
    room: input.room,
    at,
    priority: pick('priority', input.priority ?? 'normal'),
    reference: input.reference,
    audio: mode === 'audio' || output.audio !== false,
    captions: output.captions !== false,
    review: mode === 'video' && camera === 'both' && output.review !== false && output.audio !== false,
  }
}
