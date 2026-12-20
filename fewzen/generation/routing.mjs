import { checkVideo } from './video-policy.mjs'
import { catalogue } from './scenes.mjs'
import { check, keys, resolveJob } from './options.mjs'

// Existing Mac-specific presets and rigs stay on their original renderer.
export function resolveSubmission(input, get) {
  const job = normalize(input, get)
  checkVideo(job)
  return job
}

function normalize(input, get) {
  check(input && typeof input === 'object' && !Array.isArray(input), 'Supply a generation object')
  const { videoWorker, voiceWorker, voice, recordingFrom, background, scene, angle, coverage, ...rest } =
    input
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
  check(scene !== undefined || angle === undefined, 'An angle requires a scene')
  check(
    coverage === undefined || (scene !== undefined && ['face', 'upper-body'].includes(coverage)),
    'Choose face or upper-body coverage for a scene',
  )
  if (scene !== undefined)
    check(
      mode === 'video' && selected !== 'local' && speech !== 'runpod' && !background,
      'Scenes require Mac narration and RunPod video with the original background',
    )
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
      : mode === 'script' || (mac && !recordingFrom && scene === undefined)
        ? 'local'
        : 'runpod')
  if (worker === 'local') {
    check(!recordingFrom && speech !== 'runpod', 'Local render requires local speech')
    return resolveJob({ ...rest, worker })
  }
  check(['runpod', 'cloud'].includes(worker), 'Unknown worker')
  const hybrid =
    scene !== undefined ||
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
    keys(camera, [
      'style',
      'movement',
      'framing',
      'tracking',
      ...(scene !== undefined ? ['mode', 'angles', 'cuts'] : []),
    ])
    check(
      !output.camera &&
        (!camera.movement ||
          camera.movement === 'slow-push' ||
          (scene !== undefined && camera.movement === 'cinematic')) &&
        (camera.tracking === undefined || typeof camera.tracking === 'boolean'),
      'Use one camera and slow-push motion',
    )
    check(!camera.framing || (!framing && zoom === undefined), 'Specify framing once')
    if (camera.framing)
      wide.zoom = resolveJob({ worker: 'runpod', text: 'Preview', framing: camera.framing }).zoom
  }
  let angles, framingArea
  if (scene !== undefined) {
    const available = catalogue()
      .filter((s) => s.scene === scene && s.available)
      .map((s) => s.angle)
    check(available.length, 'Unknown or unavailable scene')
    check(
      !local.room && output.background === undefined && !camera?.tracking,
      'Scenes use their own background and framing anchor',
    )
    const multi = camera?.mode === 'multi'
    check(camera?.mode === undefined || multi || camera.mode === 'single', 'Choose single or multi')
    if (multi) {
      angles = camera.angles === undefined ? available : camera.angles
      check(
        angle === undefined &&
          Array.isArray(angles) &&
          angles.length === 2 &&
          new Set(angles).size === 2 &&
          (camera.cuts === undefined || camera.cuts === 'automatic'),
        'Multi needs two different angles and automatic cuts',
      )
    } else {
      check(camera?.angles === undefined && camera?.cuts === undefined, 'Choose multi for automatic cuts')
      angles = [angle === undefined ? available[0] : angle]
    }
    check(
      angles.every((a) => available.includes(a)),
      'Unavailable angle for this scene',
    )
    const supportsBody = catalogue().some((s) => s.scene === scene && angles.includes(s.angle) && s.upperBody)
    check(coverage !== 'upper-body' || supportsBody, 'No wider body crop for this angle')
    framingArea = coverage ?? (supportsBody && scene !== 'interview' ? 'upper-body' : 'face')
    if (!framing && !camera?.framing && zoom === undefined) wide.zoom = 1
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
  const result = resolveJob({ ...local, engine: '3d', output: { ...output, camera: view } }, { neural: true })
  if (source) {
    if (
      (scene && (source.job.coverage ?? 'face') !== framingArea) ||
      source.job.scene !== scene ||
      JSON.stringify(source.job.angles) !== JSON.stringify(angles)
    )
      result.newPerformance = true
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
    scene,
    angles,
    coverage: framingArea,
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
    ...(j.job.scene
      ? {
          scene: j.job.scene,
          coverage: j.job.coverage ?? 'face',
          zoom: j.job.zoom,
          ...(j.job.angles.length > 1
            ? { camera: { mode: 'multi', angles: j.job.angles, style: camera } }
            : { angle: j.job.angles[0] }),
        }
      : {}),
    title: j.title ?? j.job.script.title,
    output: {
      camera: j.job.angles?.length > 1 ? undefined : (camera ?? 'edited'),
      background: j.job.scene ? undefined : background,
      review: !!j.job.review,
    },
  }
}
