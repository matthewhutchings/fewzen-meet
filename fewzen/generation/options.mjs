import { motionClips } from '../three/motion-library.mjs'
import { existsSync } from 'node:fs'
import { defaults as performanceDefaults, poseLimits, styles, moods } from '../three/performance.mjs'
import languages from '../lab/languages.json' with { type: 'json' }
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
    fast: { engine: '3d', quality: 'preview' },
    production: { engine: '3d', quality: 'standard' },
    cinematic: { engine: '3d', quality: 'cinematic' },
    '3d': { engine: '3d' },
    studio: { portrait: 'studio' },
    relaxed: { portrait: 'relaxed' },
    preview: { engine: 'live' },
    ...Object.fromEntries(
      Object.entries(languages)
        .filter(([id]) => id !== 'en')
        .map(([language, { label }]) => [label.toLowerCase().replaceAll(' ', '-'), { language }]),
    ),
    sales: { emotion: 'confidence' },
    welcome: { expression: 'smile' },
  }).map(([name, value]) => ['matthew-' + name, { ...base, ...value, version: 1 }]),
)
export const capabilities = {
  ...choices,
  defaultVideoWorker: 'runpod',
  defaultVoiceWorker: 'local',
  worker: ['local', 'runpod', 'cloud'],
  cloudProfiles: ['wide', 'studio', 'classic'],
  engine: [...choices.engine, '3d'],
  quality3d: ['preview', 'standard', 'cinematic', '4k'],
  performanceDefaults,
  motionClip: ['none', ...motionClips()],
  poseLimits,
  style3d: Object.keys(styles),
  emotion3d: moods,
  maxLines3d: 2000,
  maxText3d: 200000,
  voice: [base.voice],
  mastering: ['standard', 'studio', 'warm'],
  generator: ['voxcpm2', 'classic', 'omnivoice'],
  englishGenerator: existsSync(
    new URL('../../.fewzen-avatar/matthew/voxcpm2-8bit/model.safetensors', import.meta.url),
  )
    ? 'voxcpm2'
    : 'classic',
  delivery: ['conversational', 'presenter', 'storytelling'],
  takes: [1, 2, 3],
  language: Object.keys(languages),
  languageLabels: Object.fromEntries(Object.entries(languages).map(([code, { label }]) => [code, label])),
  emotion: emotions,
  cue: cues,
  expression: ['neutral', 'thinking', 'looking', 'smile'],
  mode: ['video', 'audio', 'script'],
  encoder: ['software', 'hardware'],
  camera: ['both', 'edited', 'fixed', 'cinematic'],
  background: ['studio', 'transparent'],
  priority: ['normal', 'high', 'low'],
  pace: [0.8, 1.2],
  pause: [160, 2400],
  maxLines: 30,
  maxCharacters: 210,
  resolution: '1080p',
  fps: 30,
  defaults: base,
  requiresMatthew: Object.keys(languages),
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
export function cloudParts(text, limit) {
  const parts = []
  for (const line of text
    .split(/\n+/)
    .map((x) => x.trim())
    .filter(Boolean)) {
    let rest = line
    while (rest.length > limit) {
      const fragment = rest.slice(0, limit + 1)
      const stops = [...fragment.matchAll(/[.?!]\s/g)]
      const cut = stops.length ? stops.at(-1).index + 1 : fragment.lastIndexOf(' ')
      check(cut > 0, 'Break long words or URLs before submitting')
      parts.push(rest.slice(0, cut).trim())
      rest = rest.slice(cut).trim()
    }
    if (rest) parts.push(rest)
  }
  return parts
}

function resolveCloud(input) {
  keys(input, [
    'worker',
    'mode',
    'text',
    'lines',
    'reference',
    'scheduledAt',
    'priority',
    'webhook',
    'title',
    'voice',
    'language',
    'profile',
    'engine',
    'zoom',
    'framing',
    'output',
    'resolution',
    'fps',
    'quality',
  ])
  const output = input.output ?? {}
  keys(output, ['audio', 'captions', 'resolution', 'fps', 'mode'])
  const mode = input.mode ?? output.mode ?? 'video'
  check(['video', 'audio'].includes(mode), 'Cloud supports video or audio. Use Local for script only.')
  check(
    (input.language ?? 'en') === 'en' && (input.voice ?? 'matthew') === 'matthew',
    'Cloud supports Matthew in English',
  )
  const profile = pick(
    'cloudProfiles',
    input.profile ?? (mode === 'audio' || input.engine === '3d' ? 'classic' : 'wide'),
  )
  const engine = mode === 'audio' ? 'voice' : profile === 'classic' ? '3d' : 'neural'
  check(!input.engine || input.engine === engine, 'Engine does not match cloud profile')
  check(mode === 'video' || profile === 'classic', 'Use classic for cloud audio')
  check(
    input.quality === undefined || (input.quality === 'hd' && profile === 'wide'),
    'Choose the wide profile for HD',
  )
  const framing = { wide: 1, medium: 1.12, close: 1.24 }
  check(
    input.framing === undefined || (Object.hasOwn(framing, input.framing) && input.zoom === undefined),
    'Use wide, medium or close framing, or a numeric zoom',
  )
  const zoom = input.zoom ?? framing[input.framing] ?? 1.12
  check(
    profile === 'wide'
      ? Number.isFinite(zoom) && zoom >= 1 && zoom <= 1.3
      : input.zoom === undefined && input.framing === undefined,
    'Zoom is 1 to 1.3 for wide only',
  )
  const resolution = profile === 'studio' ? '512x512' : '1080p',
    fps = profile === 'studio' ? 25 : 30
  for (const obj of [input, output])
    check(
      (obj.resolution ?? resolution) === resolution && (obj.fps ?? fps) === fps,
      'Cloud profile uses ' + resolution + ' at ' + fps + ' fps',
    )
  for (const k of ['audio', 'captions'])
    if (k in output) check(typeof output[k] === 'boolean', 'Expected boolean ' + k)
  check('text' in input !== 'lines' in input, 'Supply text or lines for the cloud worker')
  if ('lines' in input)
    check(
      Array.isArray(input.lines) &&
        input.lines.every((r) => {
          keys(r, ['line'])
          return str(r.line, 3000)
        }),
      'Supply plain spoken lines',
    )
  const text = input.text ?? input.lines?.map((r) => r.line).join('\n')
  check(str(text, 3000), 'Enter up to 3000 English characters')
  const parts = cloudParts(text, profile === 'classic' ? 600 : 260)
  check(parts.length > 0 && parts.length <= 30, 'Use up to 30 cloud clips per job')
  const title = input.title ?? 'Untitled film'
  check(
    str(title, 160) && (!('reference' in input) || str(input.reference, 180)),
    'Check title and reference',
  )
  const at =
    input.scheduledAt === undefined
      ? 0
      : typeof input.scheduledAt === 'string'
        ? Date.parse(input.scheduledAt)
        : NaN
  check(Number.isFinite(at), 'Invalid scheduledAt')
  return {
    worker: 'runpod',
    mode,
    profile,
    zoom: profile === 'wide' ? zoom : undefined,
    quality: mode === 'video' ? resolution : undefined,
    priority: pick('priority', input.priority ?? 'normal'),
    reference: input.reference,
    at,
    audio: mode === 'audio' || output.audio !== false,
    captions: output.captions !== false,
    script: {
      title,
      portrait: 'business',
      engine,
      language: 'en',
      voice: 'matthew',
      lines: parts.map((line) => ({ line })),
    },
    speech: { generator: profile === 'classic' ? 'Qwen 0.6B' : 'Qwen 1.7B' },
  }
}

// Take A was read as a continuous passage. A newline remains an explicit cut.
function passages(text) {
  const lines = []
  for (const paragraph of text.trim().split(/[\r\n]+/)) {
    let rest = paragraph.trim()
    while (rest.length > 210) {
      // Prefer the last sentence that fits, then a clause, then a word.
      const window = rest.slice(0, 211)
      let cut = -1
      for (const boundary of [/(?<=[.!?]["'”’]?)\s+/g, /(?<=[,;:])\s+/g, /\s+/g]) {
        cut = [...window.matchAll(boundary)].at(-1)?.index ?? -1
        if (cut > 0) break
      }
      check(cut > 0, 'A single word exceeds 210 characters')
      const line = rest.slice(0, cut).trim()
      lines.push({ line, pause: /[?]["'”’]?$/.test(line) ? 440 : /[.!]["'”’]?$/.test(line) ? 320 : 220 })
      rest = rest.slice(cut).trimStart()
    }
    if (rest) lines.push({ line: rest })
  }
  return lines
}

export function resolveJob(input, { neural = false } = {}) {
  if (input?.worker !== undefined && pick('worker', input.worker) !== 'local') return resolveCloud(input)
  keys(input, [
    'worker',
    'title',
    'preset',
    'text',
    'lines',
    'brief',
    'voice',
    'portrait',
    'mouth',
    'engine',
    'performance',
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
  keys(v, ['name', 'language', 'pronunciation', 'mastering', 'generator', 'delivery', 'takes'])
  const voice = pick('voice', v.name ?? preset.voice)
  const requested = v.language ?? input.language ?? preset.language
  const language = pick(
    'language',
    typeof requested === 'string' && /^pt(?:[-_]br)?$/i.test(requested) ? 'pt-BR' : requested,
  )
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
  const three = (avatar.engine ?? input.engine ?? preset.engine) === '3d'
  let performance
  if (input.performance !== undefined) {
    check(three, 'Performance requires the 3D engine')
    keys(input.performance, Object.keys(performanceDefaults))
  }
  if (three) {
    performance = { ...performanceDefaults, ...input.performance }
    keys(performance.pose, Object.keys(poseLimits))
    for (const [key, value] of Object.entries(performance.pose)) {
      const [low, high] = poseLimits[key]
      check(
        Number.isFinite(value) && value >= low && value <= high,
        'Choose ' + key + ' from ' + low + ' to ' + high,
      )
    }
    check(
      Math.abs((performance.pose.headYaw ?? 0) - (performance.pose.bodyYaw ?? 0)) <= 30,
      'Keep body and head yaw within 30 degrees of each other',
    )
    pick('motionClip', performance.motionClip)
    pick('style3d', performance.style)
    pick('emotion3d', performance.emotion)
    for (const k of ['intensity', 'headMovement', 'eyeContact']) {
      const x = performance[k]
      check(Number.isFinite(x) && x >= 0 && x <= 1, 'Use 0 to 1 for ' + k)
    }
    check(['natural', 'off'].includes(performance.gestures), 'Choose natural or off for gestures')
    check(['adaptive', 'off'].includes(performance.blink), 'Choose adaptive or off for blink')
    check(typeof performance.hands === 'boolean', 'Use a boolean for hands')
    check(['standing', 'seated'].includes(performance.posture), 'Choose standing or seated')
    check(typeof performance.breathing === 'boolean', 'Use a boolean for breathing')
    check(
      Number.isInteger(performance.seed) && performance.seed >= 0 && performance.seed < 2 ** 32,
      'Use an unsigned 32-bit performance seed',
    )
  }
  const generator = pick(
    'generator',
    v.generator ?? (language === 'en' ? capabilities.englishGenerator : 'classic'),
  )
  check(
    language === 'en' || generator === 'classic',
    'Use the classic language router for non-English speech',
  )
  const directed = generator === 'voxcpm2'
  check(
    directed || (v.delivery === undefined && v.takes === undefined),
    'Delivery and take selection require VoxCPM2',
  )
  const speech = directed
    ? {
        generator,
        greetingCheck: 1,
        delivery: pick('delivery', v.delivery ?? 'conversational'),
        takes: pick('takes', v.takes ?? 1),
        emotion: performance?.emotion ?? 'automatic',
      }
    : { generator }
  const takeA =
    directed &&
    speech.delivery === 'conversational' &&
    (neural || !three || input.mode === 'audio' || input.output?.mode === 'audio')
  let script
  try {
    script = filmSettings(
      { title, language, pronunciation },
      { ...avatar, voice, ...(three ? { engine: 'detail' } : {}) },
      { ...preset, ...input, voice },
    )
    if (three) {
      script.engine = '3d'
      check(
        script.portrait === 'business' && script.mouth === 'restrained' && !input.room,
        '3D uses the Business model, default mouth and studio background',
      )
    }
    if (input.source) script.source = catalogue(input.source)
  } catch (e) {
    check(false, e.message)
  }
  check(
    ['text', 'lines', 'brief'].filter((k) => k in input).length === 1,
    'Supply exactly one of text, lines or brief',
  )
  if ('brief' in input) {
    check(str(input.brief, 1200), 'Use a short brief')
  } else {
    let lines = input.lines
    if ('text' in input) {
      check(str(input.text, three ? capabilities.maxText3d : 6500), 'Supply spoken text')
      lines = takeA
        ? passages(input.text)
        : input.text
            .trim()
            .split(/\n+|(?<=[.!?])\s+/)
            .filter((s) => s.trim())
            .flatMap((s) => {
              const parts = []
              let rest = s.trim()
              while (three && rest.length > 210) {
                const cut = rest.slice(0, 211).search(/\s+\S*$/u)
                check(cut > 0, 'A single word exceeds 210 characters')
                parts.push({ line: rest.slice(0, cut).trim(), pause: 220 })
                rest = rest.slice(cut).trimStart()
              }
              if (rest) parts.push({ line: rest })
              return parts
            })
    }
    const limit = three ? capabilities.maxLines3d : 30
    check(Array.isArray(lines) && lines.length >= 1 && lines.length <= limit, 'Use 1–' + limit + ' lines')
    script.lines = lines.map((item, i) => {
      keys(item, ['line', 'cue', 'pace', 'pause', 'seed', 'emotion', 'expression', 'services'])
      const row = {
        cue: 'explain',
        pause: 650,
        pace: 1,
        services: [],
        ...(takeA ? { seed: 217 } : {}),
        ...item,
      }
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
  keys(output, [
    'mode',
    'camera',
    'background',
    'followCamera',
    'quality',
    'encoder',
    'resolution',
    'fps',
    'audio',
    'captions',
    'review',
  ])
  const mode = pick('mode', input.mode ?? output.mode ?? 'video')
  const camera = pick('camera', output.camera ?? (three ? 'edited' : 'both'))
  check(three || camera !== 'cinematic', 'Cinematic camera requires 3D')
  check(three || output.background === undefined, 'Background settings require 3D')
  const background = three ? pick('background', output.background ?? 'studio') : undefined
  check(
    output.followCamera === undefined || (camera === 'cinematic' && typeof output.followCamera === 'boolean'),
    'Use boolean followCamera with the cinematic camera',
  )
  const followCamera = camera === 'cinematic' ? (output.followCamera ?? true) : undefined
  check(
    background !== 'transparent' || !output.review,
    'Transparent MOV files require an alpha-aware player. Disable HTML review.',
  )
  check(three || output.quality === undefined, 'Quality profiles require 3D')
  check(!three || output.encoder === undefined, '3D manages its own hardware encoder')
  const encoder = three ? undefined : pick('encoder', output.encoder ?? 'software')
  const quality = three ? pick('quality3d', output.quality ?? preset.quality ?? 'standard') : undefined
  const resolution = quality === 'preview' ? '720p' : quality === '4k' ? '2160p' : '1080p'
  check(
    (output.resolution ?? resolution) === resolution && (output.fps ?? 30) === 30,
    'This profile supports ' + resolution + ' at 30 fps',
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
    background,
    followCamera,
    quality,
    encoder,
    speech,
    mastering: pick('mastering', v.mastering ?? (takeA ? 'warm' : 'standard')),
    performance,
    room: input.room,
    at,
    priority: pick('priority', input.priority ?? 'normal'),
    reference: input.reference,
    audio: mode === 'audio' || output.audio !== false,
    captions: output.captions !== false,
    review:
      mode === 'video' &&
      background !== 'transparent' &&
      camera === 'both' &&
      output.review !== false &&
      output.audio !== false,
  }
}
