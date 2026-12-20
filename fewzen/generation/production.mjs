import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { check, keys, generator } from './options.mjs'
import { resolveSubmission } from './routing.mjs'

export const timelineRendererVersion = 'production-v3'
export const productionLimits = {
  width: 1920,
  height: 1080,
  fps: 30,
  maxSections: 120,
  maxDurationSeconds: 3600,
  maxTextCharacters: 12000,
  maxOverlays: 12,
}

export const productionCapabilities = {
  format: { width: productionLimits.width, height: productionLimits.height, fps: productionLimits.fps },
  sectionTypes: ['avatar', 'title', 'media', 'screen', 'graphic', 'spacer'],
  overlayTypes: ['lower-third', 'text', 'callout', 'image'],
  transitions: ['cut', 'fade', 'fadeblack', 'slideleft', 'wipeleft', 'circleopen'],
  titleTemplates: ['clean-intro', 'brand-card', 'end-card'],
  graphicTemplates: ['stat', 'bars', 'cards'],
  positions: [
    'top-left',
    'top-center',
    'top-right',
    'middle-left',
    'center',
    'middle-right',
    'bottom-left',
    'bottom-center',
    'bottom-right',
  ],
  maxSections: productionLimits.maxSections,
  maxDurationSeconds: productionLimits.maxDurationSeconds,
}

const sha = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const plain = (value) => value && typeof value === 'object' && !Array.isArray(value)
const text = (value, max, name) => {
  check(typeof value === 'string' && value.trim().length > 0 && value.length <= max, 'Check ' + name)
  return value.trim()
}
const duration = (value, name, { optional = false, max = 600 } = {}) => {
  if (optional && value === undefined) return undefined
  check(typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= max, 'Check ' + name)
  return Math.round(value * 1000) / 1000
}
const position = (value, fallback = 'bottom-left') => {
  const result = value ?? fallback
  check(productionCapabilities.positions.includes(result), 'Choose a supported position')
  return result
}
const color = (value, fallback) => {
  const result = value ?? fallback
  check(typeof result === 'string' && /^#[0-9a-fA-F]{6}$/.test(result), 'Use a six-digit hex colour')
  return result.toUpperCase()
}
const gain = (value, fallback) => {
  const result = value ?? fallback
  check(
    typeof result === 'number' && Number.isFinite(result) && result >= -60 && result <= 12,
    'Check audio gain',
  )
  return result
}
const assetRef = (id, getAsset, kinds) => {
  check(typeof id === 'string' && /^media_[a-f0-9]{24}$/.test(id), 'Choose an uploaded media asset')
  const asset = getAsset?.(id)
  check(asset && kinds.includes(asset.kind), 'Asset is missing or has the wrong media type')
  return asset
}
const transition = (value, index) => {
  if (value === undefined) return { type: 'cut', duration: 0 }
  check(plain(value), 'Check transitionIn')
  keys(value, ['type', 'duration'])
  const type = value.type ?? 'cut'
  check(productionCapabilities.transitions.includes(type), 'Choose a supported transition')
  if (type === 'cut') {
    check(value.duration === undefined || value.duration === 0, 'A cut has no duration')
    return { type, duration: 0 }
  }
  const seconds = duration(value.duration ?? 0.35, 'transition duration', { max: 2 })
  check(seconds >= 0.1, 'Use at least 0.1 seconds for a transition')
  check(index > 0 || seconds <= 2, 'Check transition duration')
  return { type, duration: seconds }
}

function overlay(value, getAsset) {
  check(plain(value), 'Check overlay')
  const type = value.type
  check(productionCapabilities.overlayTypes.includes(type), 'Choose a supported overlay')
  const allowed = {
    'lower-third': ['type', 'title', 'subtitle', 'position', 'at', 'duration', 'fade', 'accent'],
    text: ['type', 'text', 'position', 'size', 'color', 'at', 'duration', 'fade', 'background'],
    callout: ['type', 'title', 'text', 'position', 'at', 'duration', 'fade', 'accent'],
    image: ['type', 'asset', 'position', 'width', 'opacity', 'at', 'duration', 'fade'],
  }[type]
  keys(value, allowed)
  const at = value.at ?? 0
  check(typeof at === 'number' && Number.isFinite(at) && at >= 0, 'Check overlay start time')
  const length = duration(value.duration, 'overlay duration', { optional: true })
  const fade = value.fade ?? 0.2
  check(typeof fade === 'number' && Number.isFinite(fade) && fade >= 0 && fade <= 2, 'Check overlay fade')
  const common = { type, at, duration: length, fade, position: position(value.position) }
  if (type === 'lower-third')
    return {
      ...common,
      position: position(value.position, 'bottom-left'),
      title: text(value.title, 120, 'overlay title'),
      subtitle: value.subtitle === undefined ? undefined : text(value.subtitle, 200, 'overlay subtitle'),
      accent: color(value.accent, '#52D3C2'),
    }
  if (type === 'text') {
    const size = value.size ?? 54
    check(Number.isInteger(size) && size >= 18 && size <= 140, 'Use overlay size 18–140')
    return {
      ...common,
      position: position(value.position, 'center'),
      text: text(value.text, 300, 'overlay text'),
      size,
      color: color(value.color, '#FFFFFF'),
      background: value.background === undefined ? undefined : color(value.background, '#101828'),
    }
  }
  if (type === 'callout')
    return {
      ...common,
      title: value.title === undefined ? undefined : text(value.title, 100, 'callout title'),
      text: text(value.text, 300, 'callout text'),
      accent: color(value.accent, '#52D3C2'),
    }
  const asset = assetRef(value.asset, getAsset, ['image'])
  const width = value.width ?? 240
  const opacity = value.opacity ?? 1
  check(Number.isInteger(width) && width >= 32 && width <= 1920, 'Use overlay width 32–1920')
  check(typeof opacity === 'number' && opacity >= 0 && opacity <= 1, 'Use overlay opacity 0–1')
  return { ...common, assetId: asset.id, assetFile: asset.file, width, opacity }
}

function compileSection(raw, index, title, priority, getAsset, assets) {
  check(plain(raw), 'Check timeline section ' + (index + 1))
  keys(raw, ['id', 'duration', 'visual', 'speech', 'transitionIn', 'overlays'])
  const id = text(raw.id, 64, 'section id')
  check(
    /^[a-z][a-z0-9_-]*$/.test(id),
    'Use lowercase letters, digits, underscores or hyphens for section IDs',
  )
  const visual = raw.visual
  check(plain(visual), 'Supply a visual for section ' + id)
  const type = visual.type
  check(productionCapabilities.sectionTypes.includes(type), 'Choose a supported section visual type')
  check(!('speech' in raw) || type === 'avatar', 'Only avatar sections have speech')
  check(raw.transitionIn === undefined || index > 0, 'The first section has no incoming transition')
  const trans = transition(raw.transitionIn, index)
  const overlayList = raw.overlays ?? []
  check(
    Array.isArray(overlayList) && overlayList.length <= productionLimits.maxOverlays,
    'Use up to 12 overlays',
  )
  const overlays = overlayList.map((item) => overlay(item, getAsset))
  let length = duration(raw.duration, 'section duration', { optional: true })
  let out = { id, type, transitionIn: trans, overlays }
  let generation
  if (type === 'avatar') {
    check(length === undefined, 'Avatar duration comes from its speech')
    keys(visual, ['type', 'avatar', 'scene', 'angle', 'coverage', 'camera', 'framing', 'zoom', 'tracking'])
    check((visual.avatar ?? 'matthew') === 'matthew', 'Matthew is the available avatar')
    check(plain(raw.speech), 'Supply speech for avatar section ' + id)
    keys(raw.speech, ['text', 'delivery', 'takes', 'generator', 'mastering', 'language', 'pronunciation'])
    const spoken = text(raw.speech.text, productionLimits.maxTextCharacters, 'section speech')
    const voice = { name: 'matthew', generator }
    for (const key of ['delivery', 'takes', 'generator', 'mastering', 'language', 'pronunciation'])
      if (raw.speech[key] !== undefined) voice[key] = raw.speech[key]
    const { type: ignored, avatar: ignoredAvatar, ...view } = visual
    generation = {
      title: title + ' · ' + id,
      text: spoken,
      mode: 'video',
      worker: 'runpod',
      videoWorker: 'runpod',
      voiceWorker: 'local',
      voice,
      priority,
      output: { captions: false, review: false },
      ...view,
    }
    // Let the normal generation validator own all renderer-specific values.
    resolveSubmission(generation)
    out = { ...out, duration: null, visual: view, speech: { text: spoken, voice } }
  } else if (type === 'title') {
    keys(visual, ['type', 'template', 'headline', 'subheadline', 'background', 'accent', 'textColor', 'logo'])
    const template = visual.template ?? 'clean-intro'
    check(productionCapabilities.titleTemplates.includes(template), 'Choose a title template')
    const logo = visual.logo === undefined ? undefined : assetRef(visual.logo, getAsset, ['image'])
    if (logo) assets.set(logo.id, logo)
    out = {
      ...out,
      duration: length ?? 3,
      visual: {
        template,
        headline: text(visual.headline, 140, 'headline'),
        subheadline:
          visual.subheadline === undefined ? undefined : text(visual.subheadline, 240, 'subheadline'),
        background: color(visual.background, '#0B1626'),
        accent: color(visual.accent, '#52D3C2'),
        textColor: color(visual.textColor, '#FFFFFF'),
        ...(logo ? { logo: { assetId: logo.id, assetFile: logo.file } } : {}),
      },
    }
  } else if (type === 'graphic') {
    keys(visual, [
      'type',
      'template',
      'title',
      'subtitle',
      'value',
      'label',
      'items',
      'background',
      'accent',
      'textColor',
    ])
    const template = visual.template ?? 'stat'
    check(productionCapabilities.graphicTemplates.includes(template), 'Choose a graphic template')
    const common = {
      template,
      title: visual.title === undefined ? undefined : text(visual.title, 120, 'graphic title'),
      subtitle: visual.subtitle === undefined ? undefined : text(visual.subtitle, 200, 'graphic subtitle'),
      background: color(visual.background, '#0B1626'),
      accent: color(visual.accent, '#52D3C2'),
      textColor: color(visual.textColor, '#FFFFFF'),
    }
    if (template === 'stat') {
      common.value = text(String(visual.value ?? ''), 32, 'stat value')
      common.label = text(visual.label ?? visual.subtitle ?? visual.title ?? '', 180, 'stat label')
      delete common.subtitle
    } else {
      check(
        Array.isArray(visual.items) && visual.items.length >= 1 && visual.items.length <= 8,
        'Use 1–8 graphic items',
      )
      if (template === 'bars') {
        check(
          visual.items.every(
            (item) =>
              plain(item) &&
              typeof item.label === 'string' &&
              item.label.length > 0 &&
              item.label.length <= 80 &&
              typeof item.value === 'number' &&
              Number.isFinite(item.value) &&
              item.value >= 0,
          ),
          'Each bar needs a label and a non-negative value',
        )
        common.items = visual.items.map((item) => ({
          label: item.label,
          value: item.value,
          display:
            item.display === undefined ? String(item.value) : text(String(item.display), 32, 'bar display'),
        }))
      } else {
        check(
          visual.items.every(
            (item) =>
              plain(item) &&
              typeof item.title === 'string' &&
              item.title.length > 0 &&
              item.title.length <= 80 &&
              typeof item.text === 'string' &&
              item.text.length > 0 &&
              item.text.length <= 220,
          ),
          'Each card needs a title and text',
        )
        common.items = visual.items.map((item) => ({ title: item.title, text: item.text }))
      }
    }
    out = { ...out, duration: length ?? 4, visual: common }
  } else if (type === 'spacer') {
    keys(visual, ['type', 'color'])
    out = { ...out, duration: length ?? 1, visual: { color: color(visual.color, '#0B1626') } }
  } else {
    check(type === 'media' || type === 'screen', 'Unsupported section')
    keys(visual, ['type', 'asset', 'fit', 'zoom', 'focus', 'trimStart', 'trimEnd', 'volume', 'muted'])
    const kinds = type === 'screen' ? ['video'] : ['video', 'image']
    const asset = assetRef(visual.asset, getAsset, kinds)
    assets.set(asset.id, asset)
    const fit = visual.fit ?? (type === 'screen' ? 'contain' : 'contain')
    check(['contain', 'cover'].includes(fit), 'Choose contain or cover')
    const zoom = visual.zoom ?? 1
    check(typeof zoom === 'number' && zoom >= 1 && zoom <= 2, 'Use media zoom 1–2')
    const focus = visual.focus ?? { x: 0.5, y: 0.5 }
    check(
      plain(focus) &&
        Object.keys(focus).length === 2 &&
        ['x', 'y'].every((key) => typeof focus[key] === 'number' && focus[key] >= 0 && focus[key] <= 1),
      'Use focus x and y from 0 to 1',
    )
    const trimStart = visual.trimStart ?? 0
    const trimEnd = visual.trimEnd ?? asset.duration
    check(typeof trimStart === 'number' && trimStart >= 0, 'Check media trimStart')
    check(
      asset.duration == null ||
        (typeof trimEnd === 'number' && trimEnd > trimStart && trimEnd <= asset.duration + 0.05),
      'Check media trimEnd',
    )
    const volume = visual.volume ?? 1
    check(typeof volume === 'number' && volume >= 0 && volume <= 1, 'Use media volume 0–1')
    length ??= asset.kind === 'image' ? 5 : Math.max(0.1, trimEnd - trimStart)
    const finish = Math.round((trimStart + length) * 1000) / 1000
    check(asset.duration == null || trimStart < asset.duration, 'Media trim starts after the source ends')
    out = {
      ...out,
      duration: length,
      visual: {
        assetId: asset.id,
        assetFile: asset.file,
        assetKind: asset.kind,
        fit,
        zoom,
        focus,
        trimStart,
        trimEnd: finish,
        volume,
        muted: type === 'screen' ? visual.muted === true : visual.muted === true,
      },
    }
  }
  if (out.duration !== null) {
    check(out.duration >= 0.25, 'Sections need at least 0.25 seconds')
    check(out.transitionIn.duration < out.duration, 'Transition duration must be shorter than its section')
    for (const item of out.overlays) {
      check(item.at < out.duration, 'An overlay starts after its section ends')
      if (item.duration !== undefined) {
        check(item.duration >= 0.1, 'Overlays need at least 0.1 seconds')
        check(item.at + item.duration <= out.duration + 0.001, 'An overlay extends beyond its section')
      }
    }
  }
  return {
    ...out,
    fingerprint: sha({
      renderer: timelineRendererVersion,
      section: out,
      generation: generation ? { ...generation, title: undefined } : undefined,
    }),
    ...(generation ? { generation } : {}),
  }
}

export function compileProduction(input, { getAsset } = {}) {
  check(plain(input), 'Supply a production object')
  keys(input, ['title', 'timeline', 'format', 'audio', 'priority', 'webhook', 'thumbnail'])
  const title = text(input.title ?? 'Untitled production', 160, 'title')
  const format = input.format ?? {}
  check(plain(format), 'Check format')
  keys(format, ['width', 'height', 'fps'])
  check(
    (format.width ?? 1920) === 1920 && (format.height ?? 1080) === 1080 && (format.fps ?? 30) === 30,
    'Productions render at 1920 × 1080 and 30 fps',
  )
  check(Array.isArray(input.timeline) && input.timeline.length >= 1, 'Supply a non-empty timeline')
  check(input.timeline.length <= productionLimits.maxSections, 'Use up to 120 sections')
  const priority = input.priority ?? 'normal'
  check(['normal', 'high', 'low'].includes(priority), 'Choose normal, high or low priority')
  const assets = new Map()
  const sections = input.timeline.map((raw, index) =>
    compileSection(raw, index, title, priority, getAsset, assets),
  )
  const ids = new Set()
  for (const section of sections) {
    check(!ids.has(section.id), 'Section IDs must be unique')
    ids.add(section.id)
  }
  const knownDuration = sections.reduce((sum, section) => sum + (section.duration ?? 0), 0)
  check(knownDuration <= productionLimits.maxDurationSeconds, 'Timeline exceeds one hour')
  let audio = {}
  if (input.audio !== undefined) {
    check(plain(input.audio), 'Check audio')
    keys(input.audio, ['music', 'effects'])
    if (input.audio.music !== undefined) {
      const item = input.audio.music
      check(plain(item), 'Check music')
      keys(item, ['asset', 'gain', 'duck', 'loop', 'fadeIn', 'fadeOut'])
      const asset = assetRef(item.asset, getAsset, ['audio'])
      check(item.loop === undefined || typeof item.loop === 'boolean', 'Use a boolean loop')
      check(item.duck === undefined || typeof item.duck === 'boolean', 'Use a boolean duck')
      const fadeIn = item.fadeIn ?? 0.5,
        fadeOut = item.fadeOut ?? 0.8
      check(
        typeof fadeIn === 'number' &&
          fadeIn >= 0 &&
          fadeIn <= 20 &&
          typeof fadeOut === 'number' &&
          fadeOut >= 0 &&
          fadeOut <= 20,
        'Check music fades',
      )
      assets.set(asset.id, asset)
      audio.music = {
        assetId: asset.id,
        assetFile: asset.file,
        gain: gain(item.gain, -22),
        duck: item.duck ?? true,
        loop: item.loop ?? true,
        fadeIn,
        fadeOut,
      }
    }
    const effects = input.audio.effects ?? []
    check(Array.isArray(effects) && effects.length <= 30, 'Use up to 30 sound effects')
    audio.effects = effects.map((item) => {
      check(plain(item), 'Check sound effect')
      keys(item, ['asset', 'at', 'gain'])
      const asset = assetRef(item.asset, getAsset, ['audio'])
      check(typeof item.at === 'number' && Number.isFinite(item.at) && item.at >= 0, 'Check effect time')
      assets.set(asset.id, asset)
      return { assetId: asset.id, assetFile: asset.file, at: item.at, gain: gain(item.gain, -8) }
    })
  }
  let thumbnail
  if (input.thumbnail !== undefined) {
    check(plain(input.thumbnail), 'Check thumbnail')
    keys(input.thumbnail, ['sectionId', 'at'])
    check(ids.has(input.thumbnail.sectionId), 'Choose a thumbnail section')
    const at = input.thumbnail.at ?? 0.5
    check(typeof at === 'number' && Number.isFinite(at) && at >= 0, 'Check thumbnail time')
    thumbnail = { sectionId: input.thumbnail.sectionId, at }
  }
  return {
    title,
    format: { width: 1920, height: 1080, fps: 30 },
    priority,
    sections,
    audio,
    thumbnail,
    assets: Object.fromEntries(assets),
    configHash: sha({ title, sections: sections.map((s) => s.fingerprint), audio, thumbnail }),
  }
}

export function mediaAsset(root, id) {
  if (typeof id !== 'string' || !/^media_[a-f0-9]{24}$/.test(id)) return null
  const file = join(root, 'assets', id + '.json')
  if (!existsSync(file)) return null
  try {
    return JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    return null
  }
}
