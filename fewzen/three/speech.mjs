const clamp = (x) => Math.max(0, Math.min(1, x))
const blend = (x) => clamp(x) ** 2 * (3 - 2 * clamp(x))
const rest = [0, 0, 0, 0, 0, 0]
// Lip aperture, protrusion, spread, lower lip tuck, tongue tip, lip seal.
export function pose(p) {
  if (/[pbm]/u.test(p)) return [0, 0, 0, 0, 0, 1]
  if (/[fv]/u.test(p)) return [0.13, 0, 0.23, 1, 0, 0]
  if (/[uwʊʉ]/u.test(p)) return [0.32, 1, 0, 0, 0, 0]
  if (/[ɔɒo]/u.test(p)) return [0.69, 0.8, 0, 0, 0, 0]
  if (/[aɑæʌ]/u.test(p)) return [0.98, 0, 0.13, 0, 0, 0]
  if (/[iɪje]/u.test(p)) return [0.31, 0, 0.85, 0, 0.12, 0]
  if (/[sz]/u.test(p)) return [0.17, 0.07, 0.46, 0, 0.35, 0]
  if (/[tndɾ]/u.test(p)) return [0.23, 0, 0.17, 0, 0.69, 0]
  if (/[θð]/u.test(p)) return [0.31, 0, 0.18, 0, 1, 0]
  if (p === 'l') return [0.36, 0, 0.22, 0, 0.86, 0]
  if (/[ʃʒʧʤ]/u.test(p)) return [0.24, 0.61, 0, 0, 0.35, 0]
  if (/[ɹr]/u.test(p)) return [0.32, 0.43, 0, 0, 0.16, 0]
  if (/[ɛɜɝ]/u.test(p)) return [0.61, 0, 0.48, 0, 0.07, 0]
  if (/[əɐhŋɡgk]/u.test(p)) return [0.41, 0, 0.06, 0, 0.05, 0]
  return rest
}
// Analyse the actual PCM in 10 ms hops. Recording and live synthesis share
// a clock in sample time, independent of render frequency.
export function analyse(samples, rate) {
  const hop = Math.round(rate * 0.01)
  const result = []
  const alpha = (hz) => 1 - Math.exp((-2 * Math.PI * hz) / rate)
  const a = alpha(430),
    b = alpha(1200),
    c = alpha(3500)
  let lo = 0,
    mid = 0,
    hi = 0
  for (let i = 0; i < samples.length; i += hop) {
    let power = 0,
      bass = 0,
      vowel = 0,
      friction = 0
    for (let j = i; j < Math.min(samples.length, i + hop); j++) {
      const x = samples[j]
      lo += a * (x - lo)
      mid += b * (x - mid)
      hi += c * (x - hi)
      power += x * x
      bass += lo * lo
      vowel += (mid - lo) ** 2
      friction += (x - hi) ** 2
    }
    const rms = Math.sqrt(power / hop)
    const level = blend((rms - 0.003) / 0.027)
    const open = clamp((rms / 0.15) ** 0.55)
    const hiss = blend((friction / (power + 1e-9) - 0.04) / 0.31)
    const round = blend((bass / (power + 1e-9) - 0.35) / 0.6)
    const formant = clamp((vowel / (power + 1e-9)) * 4)
    result.push({ level, open, hiss, round, formant })
  }
  return result
}
export function acoustics(samples, time) {
  const out = { level: 0, open: 0, hiss: 0, round: 0, formant: 0 }
  let total = 0
  const center = time * 100
  for (let i = Math.floor(center) - 6; i <= center + 6; i++) {
    const w = Math.exp(-(((i - center) / 3.3) ** 2))
    const f = samples[i]
    if (f) for (const key of Object.keys(out)) out[key] += f[key] * w
    total += w
  }
  for (const key of Object.keys(out)) out[key] /= total
  return out
}
export function liveShape(features, t) {
  const { level, open, hiss, round, formant } = acoustics(features, t + 0.028)
  const jaw = level * (0.1 + 0.48 * open + 0.13 * formant) * (1 - 0.78 * hiss) * (1 - 0.21 * round)
  return [
    jaw,
    level * round * (1 - hiss) * 0.75,
    level * (0.48 * (1 - round) + 0.22 * hiss),
    level * hiss * 0.53,
    level * hiss * 0.42,
    0,
  ]
}
// Tongue gestures are independent of lip rounding and tooth visibility.
// Dental contact is only possible with clearance between the lips.
export function articulation(shape, dental = 0, back = 0, channel = 0) {
  const [aperture, round, spread, bite, tip, seal] = shape
  const available = blend(aperture / 0.16) * (1 - seal)
  const forward = clamp(dental) * blend((aperture - 0.12) / 0.16) * (1 - seal) * (1 - bite)
  const lift = clamp(tip * 1.19) * available * (1 - forward) ** 2
  const dorsum = clamp(back + 0.35 * spread + 0.18 * round) * available * (1 - forward)
  const groove = clamp(channel) * available
  return { forward, lift, dorsum, groove }
}
// Live PCM has no phone labels. Use a conservative lift for high-frequency
// consonants and follow the vowel resonance with the tongue body. Reserve
// full interdental extension for known dental fricatives in a timed take.
export function liveTongue(features, t, shape) {
  const { level, formant, hiss, round } = acoustics(features, t + 0.037)
  const next = acoustics(features, t + 0.069)
  const release = clamp((next.open - formant * 0.28) * 1.5)
  const back = level * (0.29 * round + 0.18 * (1 - formant) + 0.13 * release)
  const tongue = articulation(shape, 0, back, hiss)
  tongue.lift = clamp(tongue.lift + 0.22 * release * level * blend(shape[0] / 0.21))
  return tongue
}
// Pick voiced attacks on the 10 ms audio clock. Only use preceding samples
// so a new block of live audio never changes an earlier gesture.
export function browAccents(features, beats = [], start = 0) {
  const energy = (i) => {
    const f = features[i]
    return f ? f.level * f.open * (1 - f.hiss) : 0
  }
  for (let i = start; i < features.length; i++) {
    if (i - (beats.at(-1)?.hop ?? -100) < 96) continue
    let attack = 0,
      prior = 0
    for (let k = 0; k < 9; k++) attack += energy(i - k) / 9
    if (attack < 0.34) continue
    for (let k = 12; k < 36; k++) prior += energy(i - k) / 24
    if (attack - prior > 0.24) beats.push({ hop: i, strength: clamp(0.26 + 0.86 * (attack - prior)) })
  }
  return beats
}
export function browPose(beats, t) {
  let lift = 0,
    nod = 0,
    tilt = 0
  for (const [index, beat] of beats.entries()) {
    const d = t - beat.hop * 0.01
    if (d < -0.2 || d > 0.56) continue
    const weight = beat.strength * blend((d + 0.2) / 0.23) * blend((0.56 - d) / 0.43)
    lift += weight
    tilt += weight * Math.cos(index * 2.38)
    // The chin follows an accent, then makes a smaller return movement.
    nod +=
      beat.strength *
      (0.88 * blend((d + 0.055) / 0.18) * blend((0.37 - d) / 0.245) -
        0.24 * blend((d - 0.23) / 0.14) * blend((0.56 - d) / 0.19))
  }
  return { lift, tilt, nod }
}
// A spoken phrase has a slower expression envelope than its individual
// consonants. Evaluate on the audio clock for identical seeks and exports.
function expressionAt(lines, accents, t, shape) {
  let smile = 0,
    cheek = 0,
    think = 0,
    look = 0,
    question = 0
  const brows = browPose(accents, t)
  for (const row of lines) {
    const age = t - row.reply,
      remaining = row.end - t
    if (age < -0.16 || remaining < -0.8) continue
    const enter = blend((age + 0.12) / 0.6)
    const easeOut = blend((remaining + 0.48) / 0.86)
    const envelope = enter * easeOut
    if (/[?？]$/.test(row.line?.trim())) {
      question = Math.max(
        question,
        blend((0.81 - remaining) / 0.52) * blend((remaining + 0.39) / 0.51) * enter,
      )
    }
    if (row.expression === 'smile') {
      // Keep warmth in the cheeks through a lip seal. Let the corners
      // return sooner so pauses do not turn into a held grin.
      const warmth = 0.34 + 0.16 * brows.lift + 0.14 * blend((0.9 - remaining) / 0.6)
      const corners = enter * blend((remaining + 0.38) / 0.91) * warmth
      smile = Math.max(smile, corners * (1 - 0.57 * shape[1]) * (1 - 0.42 * shape[5]))
      cheek = Math.max(
        cheek,
        blend((age + 0.04) / 0.57) * blend((remaining + 0.7) / 0.98) * (0.43 + 0.18 * warmth),
      )
    }
    if (row.expression === 'thinking')
      think = Math.max(think, envelope * (1 - 0.66 * blend((age - 0.43) / 0.86)))
    if (row.expression === 'looking')
      look = Math.max(look, envelope * (1 - 0.84 * blend((age - 0.46) / 0.9)))
  }
  return { smile, cheek, think, look, brows: { ...brows, question }, nod: brows.nod }
}
export function timeline(lines, features = null) {
  const accents = browAccents(features ?? [])
  const frames = [],
    gestures = []
  for (const row of lines) {
    let start = row.reply
    const local = []
    for (const [raw, endTime] of row.phones) {
      const end = row.reply + endTime
      const phone = raw.replace(/[ˌˈː]/gu, '')
      if (end > start) {
        const previous = local.at(-1)
        // Word boundaries are usually voiced transitions. Stress marks and
        // vowel length indicators do not represent a closed mouth.
        if (raw === 'ː' && previous) previous.end = end
        else if (phone.trim() && pose(phone) !== rest) {
          local.push({ start, end, p: pose(phone), phone })
        } else if (end - start > 0.095 || /[,?!;.]/.test(phone))
          local.push({ start, end, p: rest, phone: '' })
      }
      start = end
    }
    if (!local.length) continue
    frames.push({ at: Math.min(row.reply - 0.025, local[0].start - 0.05), p: rest, phone: '' })
    for (const f of local) {
      // The renderer anticipates guide-aligned speech. CTC centres are
      // already on the final waveform and need no guide compensation.
      const lead = row.phoneClock === 'ctc' ? -0.055 : 0.025
      const begin = f.start - lead,
        end = f.end - lead
      const pad = f.p[5] ? Math.max(0.021, (end - begin) * 0.36) : Math.max(0, (end - begin - 0.085) * 0.5)
      const at = (begin + end) / 2
      frames.push({ ...f, at, pad })
      const target = /[θð]/.test(f.phone)
        ? 'dental'
        : /[kɡgŋ]/.test(f.phone)
          ? 'back'
          : /[szʃʒ]/.test(f.phone)
            ? 'groove'
            : null
      if (target) gestures.push({ target, at, dwell: Math.max(0.012, (end - begin) * 0.27) })
    }
    frames.push({ at: row.end, p: rest, phone: '' })
  }
  frames.sort((a, b) => a.at - b.at)
  function sample(t) {
    let lo = 0,
      hi = frames.length
    while (lo < hi) {
      const m = (lo + hi) >> 1
      if (frames[m].at < t) lo = m + 1
      else hi = m
    }
    const a = frames[lo - 1],
      b = frames[lo]
    if (!a || !b) return { p: rest, phone: '' }
    const span = b.at - a.at
    const x = a.at + Math.min(a.pad || 0, span * (a.p[5] ? 0.68 : 0.34))
    const y = b.at - Math.min(b.pad || 0, span * (b.p[5] ? 0.68 : 0.34))
    const u = blend((t - x) / Math.max(0.001, y - x))
    return { p: a.p.map((v, i) => v + (b.p[i] - v) * u), phone: (u < 0.5 ? a : b).phone }
  }
  return (t) => {
    const center = sample(t)
    const shape = [...rest]
    let hinge = 0,
      weight = 0
    // Smooth over neighbouring sounds. The mandible carries momentum
    // through brief lip contacts, the lips can close independently.
    for (let i = -6; i <= 6; i++) {
      const w = Math.exp(-((i / 3.1) ** 2))
      const { p } = sample(t + i * 0.014)
      for (let k = 0; k < 5; k++) shape[k] += w * p[k]
      hinge += w * sample(t - 0.017 + i * 0.022).p[0]
      weight += w
    }
    hinge /= weight
    for (let i = 0; i < 5; i++) shape[i] /= weight
    const seal = Math.max(center.p[5], 0.48 * (sample(t - 0.014).p[5] + sample(t + 0.014).p[5]))
    shape[0] = (0.74 * shape[0] + 0.26 * center.p[0]) * (1 - seal)
    // Lip protrusion can lead the jaw into a rounded vowel.
    const rounding = 0.37 * center.p[1] + 0.39 * shape[1] + 0.24 * sample(t + 0.052).p[1]
    shape[1] = Math.min(1, rounding * 1.29) * (1 - 0.66 * seal)
    for (const i of [3, 4]) shape[i] = Math.max(shape[i], 0.91 * center.p[i]) * (1 - seal)
    shape[5] = seal
    if (features) {
      const f = acoustics(features, t + 0.032)
      const drive = blend(f.level * 1.45) * (0.74 + 0.31 * f.open)
      const jawLevel =
        (acoustics(features, t - 0.04).level + f.level + acoustics(features, t + 0.085).level) / 3
      hinge *= 0.2 + 0.8 * blend(jawLevel * 1.45)
      const vowel = blend((center.p[0] - 0.24) / 0.42)
      const stress = vowel * f.open * (1 - f.hiss) * (1 - seal)
      const opening = shape[0] * drive
      // Retain short consonants. The jaw carries more of an accented opening
      // than the upper lip, which stays near the teeth on rounded vowels.
      shape[0] = clamp(opening + stress * (0.34 * opening + 0.09) + 0.045 * rounding * drive * (1 - seal))
      hinge = clamp(hinge * (1 + 0.24 * stress) + 0.09 * stress)
      shape[2] *= 1 - 0.52 * rounding
      for (let i = 1; i < 5; i++) shape[i] *= 0.18 + 0.82 * drive
      shape[1] = Math.max(shape[1], 0.56 * rounding * (1 - seal) * acoustics(features,t + 0.067).level)
    }
    const cues = { dental: 0, back: 0, groove: 0 }
    for (const { target, at, dwell } of gestures) {
      const dt = t - at
      const reach = dt < 0 ? 0.058 : 0.044
      if (Math.abs(dt) > dwell + reach) continue
      cues[target] = Math.max(cues[target], 1 - blend((Math.abs(dt) - dwell) / reach))
    }
    const tongue = articulation(shape, cues.dental, cues.back, cues.groove)
    const row = lines.findLast((l) => t >= l.reply && t < l.end + 0.85)
    return {
      shape,
      hinge,
      tongue,
      phone: center.phone,
      line: row?.line || '',
      ...expressionAt(lines, accents, t, shape),
    }
  }
}
