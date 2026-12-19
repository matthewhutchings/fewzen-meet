import { check, keys, resolveJob } from './options.mjs'

// Existing Mac-specific presets and rigs stay on their original renderer.
export function resolveSubmission(input, get) {
  check(input && typeof input === 'object' && !Array.isArray(input), 'Supply a generation object')
  const { videoWorker, voiceWorker, voice, recordingFrom, background, ...rest } = input
  for (const name of ['worker', 'videoWorker', 'voiceWorker'])
    if (name in input) check(typeof input[name] === 'string' && input[name].length, 'Invalid ' + name)
  if (background !== undefined) {
    keys(background, ['type'])
    check(
      ['office', 'transparent'].includes(background.type) && !input.output?.background,
      'Choose one background',
    )
    rest.output = { ...input.output, background: background.type === 'office' ? 'studio' : 'transparent' }
  }
  const nested = voice && typeof voice === 'object' && !Array.isArray(voice)
  const { worker: speaker, ...voiceSettings } = nested ? voice : {}
  if (voice !== undefined) rest.voice = nested ? voiceSettings : voice
  check(!videoWorker || !input.worker || input.worker === videoWorker, 'Conflicting video workers')
  check(!speaker || !voiceWorker || speaker === voiceWorker, 'Conflicting voice workers')
  const selected = videoWorker ?? input.worker
  const speech = speaker ?? voiceWorker
  check(speech === undefined || ['local', 'runpod'].includes(speech), 'Choose local or runpod speech')
  const mode = input.mode ?? input.output?.mode ?? 'video'
  const mac =
    input.preset ||
    input.avatar ||
    input.performance ||
    input.mouth ||
    input.portrait ||
    (input.engine && input.engine !== 'neural') ||
    Array.isArray(input.output) ||
    input.output?.encoder
  const worker =
    selected ??
    (mode === 'audio'
      ? (speech ?? 'local')
      : mode === 'script' || (mac && !recordingFrom)
        ? 'local'
        : 'runpod')
  if (worker === 'local') {
    check(!recordingFrom && speech !== 'runpod', 'Local render requires local speech')
    return resolveJob({ ...rest, worker })
  }
  check(['runpod', 'cloud'].includes(worker), 'Unknown worker')
  const hybrid =
    speech === 'local' ||
    recordingFrom !== undefined ||
    (!speech &&
      mode === 'video' &&
      (!selected || videoWorker || nested) &&
      (!input.profile || input.profile === 'wide') &&
      input.engine !== '3d')
  if (!hybrid) {
    if (nested && speaker === 'runpod') {
      keys(voiceSettings, ['name'])
      rest.voice = voiceSettings.name ?? 'matthew'
    }
    return resolveJob({ ...rest, worker })
  }
  const {
    profile = 'wide',
    engine = 'neural',
    quality,
    fps,
    resolution,
    zoom,
    framing,
    camera,
    output = {},
    worker: ignored,
    ...local
  } = rest
  check(
    mode === 'video' && engine === 'neural' && profile === 'wide',
    'Mac narration requires neural wide video',
  )
  check(
    !local.avatar &&
      !local.performance &&
      !local.portrait &&
      !local.mouth &&
      (!local.preset || local.preset === 'matthew-business'),
    'Use Local for 3D rig or portrait controls',
  )
  const wide = resolveJob({
    worker: 'runpod',
    text: 'Preview',
    profile,
    engine,
    quality,
    fps,
    resolution,
    zoom,
    framing,
  })
  keys(output, [
    'mode',
    'camera',
    'background',
    'quality',
    'resolution',
    'fps',
    'audio',
    'captions',
    'review',
  ])
  check(!output.quality || ['standard', 'cinematic'].includes(output.quality), 'Neural export uses 1080p30')
  if (camera !== undefined) {
    keys(camera, ['style', 'movement', 'framing', 'tracking'])
    check(
      !output.camera &&
        (!camera.movement || camera.movement === 'slow-push') &&
        (camera.tracking === undefined || typeof camera.tracking === 'boolean'),
      'Use one camera and slow-push motion',
    )
    check(!camera.framing || (!framing && zoom === undefined), 'Specify framing once')
    if (camera.framing)
      wide.zoom = resolveJob({ worker: 'runpod', text: 'Preview', framing: camera.framing }).zoom
  }
  let source
  if (recordingFrom !== undefined) {
    check(typeof recordingFrom === 'string' && speech !== 'runpod', 'Choose a saved recording')
    source = get(recordingFrom)
    check(
      source.status === 'completed' && source.result?.files?.timing && source.result.files.audio,
      'Select a completed job with narration',
    )
    check(
      !['lines', 'text', 'brief', 'voice', 'language', 'pronunciation', 'source'].some((k) => k in local),
      'Saved audio includes its own script and voice. Remove recordingFrom for new speech.',
    )
    local.title ??= source.title ?? source.job.script.title
    local.language = source.job.script.language
    local.text = 'Saved narration'
  }
  const view = camera?.style ?? output.camera ?? (camera?.movement ? 'cinematic' : 'edited')
  check(!camera?.movement || view === 'cinematic', 'Slow push requires cinematic camera')
  check(!local.room || output.background !== 'transparent', 'Choose a room or transparency')
  const result = resolveJob({ ...local, engine: '3d', output: { ...output, camera: view } })
  if (source) {
    result.recordingFrom = source.id
    result.speech = source.job.speech
    result.mastering = source.job.mastering
  }
  delete result.performance
  delete result.followCamera
  return {
    ...result,
    worker: 'runpod',
    voiceWorker: 'local',
    profile,
    zoom: wide.zoom,
    quality: '1080p',
    tracking: camera?.tracking ?? false,
    script: { ...result.script, engine: 'neural' },
  }
}

export function recordingCopy(j) {
  const { camera, reference, background, room } = j.job
  return {
    worker: 'runpod',
    voiceWorker: 'local',
    recordingFrom: j.id,
    reference,
    room,
    title: j.title ?? j.job.script.title,
    output: { camera: camera ?? 'edited', background, review: !!j.job.review },
  }
}
