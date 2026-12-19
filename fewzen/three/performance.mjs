// All durations in seconds. Sample by absolute time so a resumed segment has
// the same expression, blink phase and posture as uninterrupted playback.
const clamp = (x) => Math.max(0, Math.min(1, x))
const ease = (x) => clamp(x) ** 2 * (3 - 2 * clamp(x))
const pulse = (t, rise, fall) => ease(1 + t / rise) * ease(1 - t / fall)
const hold = (t, a, b) => ease(t / a) * ease((b - t) / a)
function random(seed) {
  let n = seed >>> 0
  return () => {
    n = (Math.imul(1664525, n) + 1013904223) >>> 0
    return n / 4294967296
  }
}
export const styles = {
  professional: 0.8,
  conversational: 1,
  sales: 1.12,
  educational: 0.92,
  friendly: 1.04,
  serious: 0.72,
  energetic: 1.22,
}
export const moods = [
  'automatic',
  'neutral',
  'confidence',
  'curiosity',
  'concern',
  'amusement',
  'enthusiasm',
  'reassurance',
  'thoughtfulness',
  'seriousness',
  'surprise',
  'empathy',
]
export const poseLimits = {
  bodyYaw: [-30, 30],
  headYaw: [-25, 25],
  bodyPitch: [-5, 5],
  headPitch: [-8, 8],
  bodyRoll: [-5, 5],
  headRoll: [-8, 8],
  x: [-25, 25],
  y: [-8, 2],
}
export const defaults = {
  pose: {},
  style: 'conversational',
  emotion: 'automatic',
  intensity: 0.72,
  gestures: 'natural',
  headMovement: 0.78,
  eyeContact: 0.84,
  blink: 'adaptive',
  breathing: true,
  seed: 42,
}
function mood(row, p) {
  if (p.emotion !== 'automatic') return p.emotion
  if (row.emotion && row.emotion !== 'neutral') return row.emotion
  if (row.expression === 'thinking') return 'thoughtfulness'
  if (row.cue === 'question' || /[?？]$/.test(row.line)) return 'curiosity'
  if (row.cue === 'assure') return 'reassurance'
  if (row.cue === 'invite') return 'friendly'
  if (row.cue === 'promise') return 'confidence'
  if (/[!！]$/.test(row.line)) return 'enthusiasm'
  return (
    { friendly: 'friendly', serious: 'seriousness', sales: 'confidence', energetic: 'enthusiasm' }[
      p.style
    ] ?? 'neutral'
  )
}
export function planPerformance(rows, duration, options = {}) {
  const p = { ...defaults, ...options },
    rand = random(p.seed)
  const events = []
  const add = (kind, start, end, values = {}) => events.push({ kind, start, end, ...values })
  const pauses = []
  for (const [i, row] of rows.entries()) {
    const gap = (rows[i + 1]?.reply ?? duration) - row.end
    if (gap > 0.12) pauses.push(row.end + Math.min(0.21, gap * 0.43))
    const emotion = mood(row, p)
    const sign = rand() < 0.5 ? -1 : 1
    add('line', row.reply - 0.28, row.end + 0.52, {
      emotion,
      sign,
      amount: 0.7 + 0.3 * rand(),
      negative: /\b(no|never|cannot|can't|don't|won't)\b/i.test(row.line),
    })
    if (i && rand() > 0.38) add('shift', row.reply - 0.6, row.reply + 1.3 + rand() * 2, { sign })
    // Long explanations get a second change of support, often at a comma.
    if (row.end - row.reply > 5.5) {
      const comma = row.phones?.find(
        ([phone, at]) => /[,;:]/.test(phone) && at > 1.8 && at < row.end - row.reply - 1.5,
      )
      const pivot = comma ? row.reply + comma[1] : (row.end + row.reply) * 0.5
      add('shift', pivot - 0.42, Math.min(row.end + 0.35, pivot + 2.3), { sign: -sign })
    }
  }
  // Prefer nearby breath groups, without forcing a blink at every pause.
  function nearest(t, tolerance) {
    const near = pauses.find((v) => Math.abs(t - v) < tolerance)
    return near ?? t
  }
  if (p.blink !== 'off') {
    let lastDouble = -15
    for (let t = 1.4 + rand() * 2; t < duration + 0.3;) {
      const peak = nearest(t, 0.72)
      const blink = (at, fast) =>
        add('blink', at - 0.15, at + 0.32, {
          at,
          down: 0.078 + 0.03 * rand(),
          up: (fast ? 0.128 : 0.152) + rand() * 0.052,
          dwell: 0.032 + 0.022 * rand(),
          lead: rand() < 0.5 ? -0.004 : 0.004,
        })
      blink(peak, false)
      if (rand() < 0.095 && peak - lastDouble > 25 && peak < duration - 1) {
        blink(peak + 0.38 + rand() * 0.09, true)
        lastDouble = peak
      }
      t = peak + 2.48 + rand() * 3.35
    }
  }
  for (let t = 1.8 + rand() * 2; t < duration; t += 3.4 + rand() * 2.9) {
    const at = nearest(t, 0.65)
    add('glance', at, at + 0.68 + 0.42 * rand(), { sign: rand() < 0.5 ? -1 : 1, down: rand() * 0.7 })
  }
  for (let t = 0.28; t < duration; t += 0.38 + rand() * 1.15)
    add('fix', t, t + 0.18 + rand() * 0.29, { sign: rand() * 2 - 1 })
  if (p.breathing) {
    for (let t = -0.45; t < duration;) {
      const end = nearest(t + 3.65 + rand() * 1.88, 0.8)
      add('breath', t, end, { amount: 0.65 + 0.35 * rand() })
      t = end
    }
  }
  return { p, events: events.sort((a, b) => a.start - b.start) }
}
export function windowPlan({ p, events }, start, end) {
  return { p, events: events.filter((e) => e.end >= start && e.start <= end) }
}
// Normalised autocorrelation on 6 kHz mono. Prefer the first strong
// periodic peak to avoid treating a harmonic as a new vocal accent.
export function pitchHz(x, center) {
  const s = new Float32Array(288)
  let mean = 0
  for (let i = 0; i < s.length; i++) {
    const j = center + (i - 144) * 4
    s[i] = ((x[j] || 0) + (x[j + 1] || 0) + (x[j + 2] || 0) + (x[j + 3] || 0)) * 0.25
    mean += s[i] / s.length
  }
  for (let i = 0; i < s.length; i++) s[i] -= mean
  const r = []
  let best = 0.64
  for (let d = 16; d <= 86; d++) {
    let a = 0,
      b = 0,
      c = 0
    for (let j = 0; j < 200; j++) {
      const v = s[j],
        w = s[j + d]
      a += v * w
      b += v * v
      c += w * w
    }
    r[d] = b > 0.009 ? a / Math.sqrt(b * c + 1e-12) : 0
    best = Math.max(best, r[d])
  }
  for (let d = 17; d < 86; d++)
    if (r[d] > 0.92 * best && r[d] >= r[d - 1] && r[d] > r[d + 1]) return 6000 / d
  return 0
}
export function inflections(pcm, features, offset) {
  const points = []
  for (let i = 4; i < features.length - 4; i += 4) {
    const f = features[i]
    const hz = f.level > 0.38 ? pitchHz(pcm, i * 240) : 0
    const prior = points.slice(-12).filter((x) => x.hz)
    const base = prior.length ? prior.reduce((a, x) => a + x.hz, 0) / prior.length : hz
    const rise = hz && base ? Math.max(-1, Math.min(1, 3 * Math.log2(hz / base))) : 0
    const level = f.open * f.level * (1 - f.hiss)
    const attack = level - (points.at(-4)?.level ?? level)
    const weight = hz ? 0.4 * level + 0.38 * Math.max(0, attack) + 0.32 * Math.abs(rise) : 0
    points.push({ at: offset + i / 100, hz, level, weight, rise })
  }
  // Local maximum suppression has finite support, unlike a refractory timer
  // reset at each chunk. Two seconds of audio overlap cover both sides.
  return points.filter(
    (pt, i) =>
      pt.weight > 0.45 &&
      points
        .slice(Math.max(0, i - 21), i + 22)
        .every((q) => q.weight < pt.weight || (q.weight === pt.weight && q.at >= pt.at)),
  )
}
export function perform(s, t, plan, accents) {
  const { p, events } = plan
  const intensity = p.intensity * styles[p.style],
    head = p.gestures === 'off' ? 0 : p.headMovement * intensity
  const lids = [0, 0]
  let nod = 0,
    tilt = 0,
    yaw = 0,
    lean = 0,
    shift = 0,
    breath = 0,
    gx = 0,
    gy = 0,
    accent = 0,
    asym = 0
  let smile = 0,
    inner = 0,
    knit = 0,
    tension = 0,
    squint = 0,
    flare = 0,
    cheek = 0
  for (const e of events) {
    if (t < e.start || t > e.end) continue
    const d = t - e.start,
      len = e.end - e.start
    if (e.kind === 'blink') {
      for (let i = 0; i < 2; i++) {
        const v = t - e.at + (i ? e.lead : -e.lead)
        lids[i] = Math.max(lids[i], ease(1 + v / e.down) * ease(1 - (v - e.dwell) / e.up))
      }
    } else if (e.kind === 'breath') {
      breath = e.amount * pulse(d - 0.24 * len, 0.24 * len, 0.76 * len)
    } else if (e.kind === 'shift') {
      shift += e.sign * hold(d, 0.76, len)
    } else if (e.kind === 'fix') {
      gx += 0.115 * e.sign * hold(d, 0.065, len)
    } else if (e.kind === 'glance') {
      const strength = Math.sqrt(1 - p.eyeContact)
      gx += 1.32 * e.sign * strength * hold(d, 0.105, len)
      gy += e.down * strength * hold(d, 0.12, len)
      yaw += 0.064 * e.sign * strength * hold(d - 0.12, 0.27, len - 0.12)
    } else if (e.kind === 'line') {
      const a = hold(d, 0.58, len) * e.amount
      const entry = pulse(d - 0.56, 0.56, 0.95) * e.amount
      const finish = pulse(d - len + 0.66, 0.83, 0.66)
      if (e.negative) yaw += 0.048 * e.sign * Math.sin((d - 0.12) * 8) * hold(d, 0.34, 1.1)
      yaw += 0.058 * e.sign * entry
      tilt += 0.015 * e.sign * a
      switch (e.emotion) {
        case 'curiosity':
          inner += 0.29 * a
          asym += e.sign * (0.49 * entry + 0.31 * finish)
          tilt += e.sign * (0.076 * entry + 0.055 * finish)
          nod -= 0.054 * finish
          lean += 0.48 * finish
          break
        case 'concern':
        case 'empathy':
          inner += 0.48 * a
          knit += 0.72 * a
          tension += 0.38 * a
          lean += 0.55 * a
          tilt += e.sign * 0.046 * a
          smile += e.emotion === 'empathy' ? 0.16 * finish : 0
          break
        case 'friendly':
        case 'reassurance':
        case 'amusement':
        case 'enthusiasm': {
          const warmth = { friendly: 0.45, reassurance: 0.34, amusement: 0.78, enthusiasm: 0.58 }[e.emotion]
          smile += warmth * (0.46 * a + 0.54 * entry + 0.44 * finish)
          cheek += warmth * (0.53 * a + 0.32 * entry + 0.45 * finish)
          squint += warmth * 0.28 * a
          asym += e.sign * 0.18 * entry
          nod += 0.044 * pulse(d - 0.73, 0.48, 0.56)
          lean += 0.37 * entry
          if (e.emotion === 'enthusiasm') {
            inner += 0.52 * entry
            flare += 0.33 * a
          }
          break
        }
        case 'confidence':
        case 'seriousness':
          tension += 0.32 * a
          squint += 0.19 * a
          knit += 0.3 * a
          nod += 0.065 * finish
          lean += 0.4 * entry
          break
        case 'thoughtfulness':
          knit += 0.41 * entry
          asym += 0.33 * a
          tilt -= 0.055 * entry
          gy += 0.58 * entry * (1 - p.eyeContact) * 3
          break
        case 'surprise':
          inner += 0.83 * entry
          flare += 0.5 * entry
          nod -= 0.083 * entry
          break
      }
    }
  }
  for (const beat of accents) {
    const dt = t - beat.at
    if (dt < -0.33 || dt > 0.65) continue
    const w = beat.weight
    accent += w * pulse(dt + 0.05, 0.22, 0.34)
    asym += beat.rise * 0.42 * pulse(dt, 0.23, 0.39)
    nod +=
      w *
      (0.099 * pulse(dt - 0.095, 0.21, 0.35) -
        0.029 * pulse(dt + 0.14, 0.18, 0.19) -
        0.018 * pulse(dt - 0.4, 0.15, 0.24))
    lean += w * 0.31 * pulse(dt - 0.07, 0.32, 0.56)
  }
  const lipRoom = (1 - 0.72 * s.shape[1]) * (1 - 0.78 * s.shape[5]) * (1 - 0.45 * s.shape[0])
  const warmth = clamp(smile * intensity)
  return {
    ...s,
    smile: Math.max(s.smile, warmth * lipRoom),
    cheek: Math.max(s.cheek ?? 0, clamp(cheek * intensity)),
    brows: { ...s.brows, lift: clamp(accent * intensity * 0.87), tilt: asym * intensity },
    think: s.think * head,
    look: s.look * head,
    nod: 0,
    pose: p.pose,
    motion: {
      lids,
      breath,
      gx,
      gy,
      shift: head * Math.tanh(shift),
      lean: head * lean,
      yaw: head * (yaw + 0.093 * Math.tanh(shift)),
      tilt: head * tilt,
      nod: head * nod,
      inner: clamp(inner * intensity),
      knit: clamp(knit * intensity),
      squint: clamp(squint * intensity),
      tension: clamp(tension * intensity),
      flare: clamp(flare * intensity),
      dimple: warmth * lipRoom,
      side: asym * intensity,
    },
  }
}
