// Feed HeadAudio the same scheduled PCM as the player. Its 16 ms events are
// sampled on the audio clock, never the animation frame or network clock.
import { Processor } from './headaudio/processor.mjs'
import { Training } from './headaudio/training.mjs'
import { articulation, liveShape, liveTongue, pose } from './speech.mjs'

const phones = ['ɑ', 'ɛ', 'i', 'ɔ', 'u', 'm', 's', 'θ', 't', 'f', 'k', 'n', 'ɹ', 'ʃ', '']
export async function loadVisemes(url = './headaudio/model-en-mixed.bin') {
  const { model } = await new Training().loadModel(url)
  return model
}
export function detector(model, rate = 24000) {
  const events = []
  let offset = 0,
    processed = 0
  const node = new Processor(
    { sampleRate: rate },
    {
      port: {
        postMessage(e) {
          if (e.event === 'viseme') events.push({ t: e.t + offset, id: e.viseme })
        },
      },
    },
  )
  node.classifier.import({ model })
  return {
    events,
    push(pcm, start = processed / rate) {
      offset = start - processed / rate
      node.process(pcm)
      processed += pcm.length
    },
  }
}
const clamp = (x) => Math.max(0, Math.min(1, x))
export function speechMotion(features, time, events = []) {
  const shape = liveShape(features, time)
  // Reject isolated consonant guesses, particularly TH and lip closures.
  const weights = new Float32Array(15)
  const center = time + 0.034
  let sum = 0
  for (let i = events.length - 1; i >= 0; i--) {
    const { t, id } = events[i],
      dt = t - center
    if (dt < -0.076) break
    if (dt > 0.06) continue
    const w = Math.exp(-((dt / 0.035) ** 2))
    weights[id] += w
    sum += w
  }
  const strength = clamp(sum / 3.4)
  const support = (i) => clamp((weights[i] - 1) / 1.42)
  const seal = support(5)
  const dental = support(7)
  const target = Array(5).fill(0)
  let best = 14
  for (let i = 0; i < 14; i++) {
    if (weights[i] > weights[best]) best = i
    const p = pose(phones[i])
    for (let k = 0; k < 5; k++) target[k] += (p[k] * weights[i]) / (sum || 1)
  }
  const drive = clamp(shape[0] * 7 + shape[2] * 1.4 + shape[1] * 2)
  const prior = liveTongue(features, time, shape)
  for (let k = 0; k < 5; k++) {
    const blend = strength * [0.45, 0.68, 0.6, 0.82, 0.74][k]
    shape[k] = (shape[k] * (1 - blend) + target[k] * drive * blend) * (1 - seal)
  }
  shape[5] = seal
  const tongue = articulation(shape, dental, support(10) * 0.65, support(6))
  tongue.lift = Math.max(tongue.lift, prior.lift * (1 - dental) * (1 - seal) * 0.65)
  tongue.dorsum = Math.max(tongue.dorsum, prior.dorsum * (1 - seal))
  return { shape, tongue, phone: strength > 0.22 ? phones[best] : '' }
}

// Playback comparison only. UniTalker predicts the jaw and lip envelope,
// while the phoneme track retains brief seals and tongue contact.
export function neuralMotion(s, frames, time) {
  const frame = frames[Math.floor(time * 30)]
  if (!frame) return s
  const [jaw, close, right, left, forward, lower, stretch, pucker, funnel] = frame
  const shape = [...s.shape],
    open = 1 - shape[5]
  const energy = clamp(shape[0] * 7 + shape[1] + shape[2])
  const aperture = clamp((jaw - 0.045) * 2.6 + 0.65 * lower - 0.95 * close)
  shape[0] = 0.38 * shape[0] + 0.62 * energy * open * aperture
  shape[1] = 0.57 * shape[1] + 0.43 * energy * open * clamp((pucker + funnel - 0.225) * 5)
  shape[2] = 0.66 * shape[2] + 0.34 * energy * open * clamp((stretch - 0.144) * 11)
  return {
    ...s,
    shape,
    hinge: 0.42 * s.hinge + 0.58 * energy * clamp((jaw - 0.045) * 3.7),
    jawSide: Math.max(-1, Math.min(1, (right - left - 0.015) * 15)) * energy,
    jawForward: clamp((forward - 0.055) * 10) * energy,
  }
}
