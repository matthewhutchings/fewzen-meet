// Only the generation API is restricted. Offline tools still use the full
// renderer catalogue, including the shared long-script validator.
import { capabilities, check, imageOptions, sceneVideoOptions } from './options.mjs'

export const disabledMessage = '3D video is disabled. Use neural video or the local Detail renderer.'
export function disabledVideo(job) {
  return job.mode === 'video' && (job.script.engine === '3d' || job.profile === 'classic')
}

export function checkVideo(job) {
  check(!disabledVideo(job), disabledMessage)
}

export const apiCapabilities = {
  ...capabilities,
  mode: [...capabilities.mode, 'image'],
  image: imageOptions,
  sceneVideo: sceneVideoOptions,
  engine: capabilities.engine.filter((name) => name !== '3d'),
  presets: Object.fromEntries(Object.entries(capabilities.presets).filter(([, p]) => p.engine !== '3d')),
  cloudProfiles: capabilities.cloudProfiles.filter((name) => name !== 'classic'),
  maxLinesNeural: capabilities.maxLines3d,
  maxTextNeural: capabilities.maxText3d,
}
for (const key of [
  'quality3d',
  'performanceDefaults',
  'motionClip',
  'poseLimits',
  'style3d',
  'emotion3d',
  'maxLines3d',
  'maxText3d',
])
  delete apiCapabilities[key]
