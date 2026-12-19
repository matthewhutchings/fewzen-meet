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
  hands: false,
  posture: 'standing',
  motionClip: 'none',
  seed: 42,
}
function mood(row, p) {
  if (p.emotion !== 'automatic') return p.emotion
  if (row.emotion && row.emotion !== 'neutral') return row.emotion
  if (
    /\b(?:glad|delighted|thrilled|wonderful|congratulations|happy|grateful|love)\b/i.test(row.line) &&
    !/[?？]/.test(row.line) &&
    !/\b(?:not|never|isn't|aren't)\b/i.test(row.line)
  )
    return 'friendly'
  if (row.expression === 'thinking') return 'thoughtfulness'
  if (row.cue === 'question' || /[?？][’”"')]*$/.test(row.line)) return 'curiosity'
  if (row.cue === 'assure') return 'reassurance'
  if (row.cue === 'invite') return 'friendly'
  if (row.cue === 'promise') return 'confidence'
  if (/[!！][’”"')]*$/.test(row.line)) return 'enthusiasm'
  return (
    { friendly: 'friendly', serious: 'seriousness', sales: 'confidence', energetic: 'enthusiasm' }[p.style] ??
    'neutral'
  )
}
// Group speech into thoughts without splitting the recorded take. Prefer actual
// pauses to text-length estimates and leave abbreviations and decimals intact.
export function phrases(row) {
  const text = row.line ?? ''
  const stops = [...text.matchAll(/[.!?…。！？]+[’”"')]*(?:\s+|(?=[^\x00-\x7f]))/gu)].filter(
    (m) => !/(?:\b(?:Mr|Ms|Dr|Mrs|Prof|St)|\b[A-Z])\.$/i.test(text.slice(0, m.index + 1)),
  )
  const duration = row.end - row.reply
  if (!stops.length || duration < 1.1) return [row]
  const gaps = [...(row.pauses ?? [])]
  if (!gaps.length) {
    let prev = 0
    for (const [phone, end] of row.phones ?? []) {
      if (!phone.trim() && end - prev > 0.14 && prev > 0.1 && end < duration - 0.1)
        gaps.push((end + prev) / 2)
      prev = end
    }
  }
  const cuts = [],
    out = []
  let last = 0
  for (const m of stops) {
    const index = m.index + m[0].length
    if (index >= text.length) continue
    const units = (s) => s.match(/[\p{L}\p{N}]+(?:[’'][\p{L}]+)*/gu)?.length ?? 0
    const estimate =
      duration *
      ((0.48 * index) / text.length + (0.52 * units(text.slice(0, index))) / Math.max(1, units(text)))
    const available = gaps.filter((g) => g > last + 0.42 && g < duration - 0.42)
    const nearest = available.sort((a, b) => Math.abs(a - estimate) - Math.abs(b - estimate))[0]
    // Equal counts need not imply correspondence: a pause can occur midway
    // through a sentence while two consecutive questions run together.
    const at = Math.abs(nearest - estimate) < Math.min(0.88, duration * 0.18) ? nearest : estimate
    if (at - last < 0.46 || duration - at < 0.46) continue
    cuts.push({ at, index })
    last = at
  }
  if (!cuts.length) return [row]
  let start = 0,
    first = 0
  for (const { at, index } of [...cuts, { at: duration, index: text.length }]) {
    const line = text.slice(first, index).trim()
    const emphasis = line.search(
      /\b(?:glad|delighted|thrilled|wonderful|congratulations|happy|grateful|love)\b/i,
    )
    const warmAt = emphasis < 0 ? 0 : ((at - start) * emphasis) / line.length
    out.push({
      ...row,
      line,
      warmAt,
      reply: row.reply + start,
      end: row.reply + at,
      cue: row.cue === 'question' && !/[?？]/.test(line) ? 'explain' : row.cue,
    })
    first = index
    start = at
  }
  return out
}
export function planPerformance(rows, duration, options = {}, track = null) {
  const p = { ...defaults, ...options },
    rand = random(p.seed),
    bodyRand = random(p.seed ^ 0x579f)
  const events = []
  const add = (kind, start, end, values = {}) => events.push({ kind, start, end, ...values })
  if (track && p.gestures !== 'off') {
    // Fade to procedural performance at the ends. Never reset the clock at
    // a render segment boundary or hold a captured pose through the tail.
    const length = (track.frames.length - 1) / track.fps
    for (let start = 0; start < duration; start += length + 1.5) {
      add('capture', start, Math.min(start + length, duration), { track })
    }
  }
  const pauses = []
  for (const [i, row] of rows.entries()) {
    // Internal pauses are measured from the selected take, relative to speech onset.
    const pauseStart = pauses.length
    for (const at of row.pauses ?? []) {
      if (at > 0 && row.reply + at < row.end) pauses.push(row.reply + at)
    }
    const gap = (rows[i + 1]?.reply ?? duration) - row.end
    if (gap > 0.12) pauses.push(row.end + Math.min(0.21, gap * 0.43))
    const thoughts = phrases(row)
    for (const [j, part] of thoughts.entries()) {
      const emotion = mood(part, p)
      const sign = rand() < 0.5 ? -1 : 1
      const span = part.end - part.reply
      const nextQuestion = emotion === 'curiosity' && j > 0 && mood(thoughts[j - 1], p) === 'curiosity'
      add('line', part.reply - 0.28, part.end + 0.52, {
        emotion,
        sign,
        nextQuestion,
        warmAt: part.warmAt ?? 0,
        amount: 0.7 + 0.3 * rand(),
        negative: /\b(no|never|cannot|can't|don't|won't)\b/i.test(part.line),
      })
      // One coordinated weight transfer. The eyes lead the turn, the
      // clavicles follow it and settle after the head comes to rest.
      if (span > 0.75 && (j || i || span > 2)) {
        const at = part.reply + Math.min(0.35, span * 0.2)
        add('support', at - 0.58, at + Math.min(3.1, span + 0.35), {
          sign: nextQuestion ? -sign : sign,
          amount: 0.65 + 0.35 * bodyRand(),
          question: emotion === 'curiosity',
          nextQuestion,
        })
      }
      if (span > 4.4) {
        const middle = (part.reply + part.end) / 2
        const pivot =
          pauses
            .slice(pauseStart)
            .findLast((x) => x > part.reply + 1.4 && x < part.end - 1.5 && Math.abs(x - middle) < 1) ?? middle
        add('shift', pivot - 0.52, Math.min(part.end + 0.35, pivot + 2.3), { sign: -sign })
      }
    }
  }
  // Prefer nearby breath groups, without forcing a blink at every pause.
  function nearest(t, tolerance) {
    let low = 0,
      high = pauses.length
    while (low < high) {
      const mid = (low + high) >>> 1
      if (pauses[mid] < t) low = mid + 1
      else high = mid
    }
    const left = pauses[low - 1] ?? -Infinity,
      right = pauses[low] ?? Infinity
    const near = t - left < right - t ? left : right
    return Math.abs(t - near) < tolerance ? near : t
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
  for (let d = 17; d < 86; d++) if (r[d] > 0.92 * best && r[d] >= r[d - 1] && r[d] > r[d + 1]) return 6000 / d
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
    cheek = 0,
    shoulder = 0,
    widen = 0,
    gesture = 0
  for (const e of events) {
    if (t < e.start || t > e.end) continue
    const d = t - e.start,
      len = e.end - e.start
    if (e.kind === 'capture') {
      const index = d * e.track.fps
      const i = Math.min(Math.floor(index), e.track.frames.length - 2)
      const a = e.track.frames[i],
        b = e.track.frames[i + 1]
      const mix = hold(d, 0.5, len)
      const at = (k) => (a[k] + (b[k] - a[k]) * (index - i)) * mix
      nod += at(0) * 0.76
      yaw += at(1) * 0.65
      tilt += at(2) * 0.7
      accent += 0.74 * at(3)
      asym += 0.74 * at(4)
    } else if (e.kind === 'blink') {
      for (let i = 0; i < 2; i++) {
        const v = t - e.at + (i ? e.lead : -e.lead)
        lids[i] = Math.max(lids[i], ease(1 + v / e.down) * ease(1 - (v - e.dwell) / e.up))
      }
    } else if (e.kind === 'breath') {
      breath = e.amount * pulse(d - 0.24 * len, 0.24 * len, 0.76 * len)
    } else if (e.kind === 'shift') {
      shift += e.sign * hold(d, 0.76, len)
    } else if (e.kind === 'support') {
      const span = Math.min(0.7, len * 0.36)
      const support = e.sign * e.amount
      const settle = hold(d - 0.12, span, len - 0.12)
      const arrive = pulse(d - 0.62, 0.48, 0.68)
      const focus = pulse(d - 0.29, 0.11, 0.36)
      gx += 0.92 * support * focus * Math.sqrt(1 - p.eyeContact)
      gy += (e.question ? -0.25 : 0.42) * focus * (1 - p.eyeContact)
      shift += 0.72 * support * settle
      yaw += support * (0.066 * arrive + 0.035 * settle)
      tilt += support * 0.045 * settle
      shoulder += support * hold(d - 0.26, span, len - 0.26)
      gesture += (e.nextQuestion ? 0 : support) * pulse(d - 1.08, 0.99, Math.min(1.56, len - 1.08))
      lean += (e.question ? 0.72 : 0.29) * e.amount * settle
      nod += (e.question && !e.nextQuestion ? -0.073 : 0.066) * arrive * e.amount
      widen += (e.question ? 0.76 : 0.22) * arrive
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
          inner += 0.25 * a + 0.4 * entry
          accent += (e.nextQuestion ? 0.39 : 0.72) * entry + 0.18 * finish
          widen += 0.5 * entry
          if (e.nextQuestion) {
            nod += 0.083 * entry
            knit += 0.19 * a
          }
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
          const warmth =
            (e.warmAt > 0 ? 0.26 + 0.84 * ease((d - e.warmAt + 0.47) / 0.68) : 1) *
            { friendly: 0.45, reassurance: 0.34, amusement: 0.78, enthusiasm: 0.58 }[e.emotion]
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
    widen += 0.34 * w * pulse(dt + 0.085, 0.18, 0.39)
    accent += w * pulse(dt + 0.05, 0.22, 0.34)
    asym += beat.rise * 0.42 * pulse(dt, 0.23, 0.39)
    nod +=
      w *
      (0.165 * pulse(dt - 0.095, 0.21, 0.35) -
        0.043 * pulse(dt + 0.14, 0.18, 0.19) -
        0.018 * pulse(dt - 0.4, 0.15, 0.24))
    lean += w * 0.31 * pulse(dt - 0.07, 0.32, 0.56)
  }
  const lipRoom = (1 - 0.72 * s.shape[1]) * (1 - 0.78 * s.shape[5]) * (1 - 0.45 * s.shape[0])
  const warmth = clamp(smile * intensity)
  return {
    ...s,
    smile: Math.max(s.smile, warmth * lipRoom),
    cheek: Math.max(s.cheek ?? 0, clamp(cheek * intensity)),
    brows: {
      ...s.brows,
      lift: clamp(intensity * (0.11 + accent + 0.43 * (s.brows?.lift ?? 0))),
      tilt: Math.tanh(asym * intensity * 1.45),
    },
    think: s.think * head,
    look: s.look * head,
    nod: 0,
    pose: p.pose,
    hands: p.hands,
    posture: p.posture,
    motion: {
      lids,
      breath,
      gx,
      gy,
      shift: head * Math.tanh(shift) * (p.posture === 'seated' ? 0.52 : 1),
      shoulder: head * Math.tanh(shoulder + shift * 0.32),
      gesture: head * Math.tanh(gesture),
      widen: clamp(widen * intensity),
      lean: head * (p.posture === 'seated' ? 0.28 + 1.65 * Math.tanh(lean) : 1.45 * Math.tanh(lean)),
      yaw: head * 0.24 * Math.tanh((yaw + 0.114 * Math.tanh(shift)) / 0.24),
      tilt: head * 0.16 * Math.tanh(tilt / 0.16),
      nod: head * 0.23 * Math.tanh(nod / 0.23),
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
