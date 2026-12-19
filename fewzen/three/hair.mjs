// Hair is a separate volume in the head's registered pixel coordinates.
// The crown is wider at the curled front and falls away into a close taper above each ear.
import * as T from 'three'
const { sin, cos, PI, abs, min, max, pow, exp } = Math
const mix = (a, b, t) => a + (b - a) * t
const clamp = (t) => max(0, min(1, t))
const ease = (t) => clamp(t) ** 2 * (3 - 2 * clamp(t))
const bell = (x, w) => exp(-((x / w) ** 2))
const point = ([x, y, z]) => [(x - 254) / 244, (422 - y) / 244, z / 244]
export function surface(theta, t) {
  const a = sin(theta),
    b = cos(theta)
  const top = clamp(t),
    side = max(0, t - 1)
  const radial = pow(sin(PI * 0.5 * top), 0.68)
  const quiff = ease((b + 0.1) / 0.9)
  const wave =
    (sin(13 * theta + top * 5) + 0.5 * sin(24 * theta - top * 7) + 0.3 * sin(37 * theta + top * 13)) *
    radial
  const ridge = wave * (4 + quiff * 4) * ease((1.25 - t) / 0.65)
  const taper = ease(side * 0.86)
  const width =
    222 +
    3 * a +
    ridge +
    4.3 * sin(19 * t + 7 * theta) * ease((1.32 - t) / 0.54) -
    22 * taper -
    31 * ease((side - 0.94) / 0.28)
  const x = 258 + a * width * radial
  const rear = ease((-b + 0.05) / 0.8)
  const z =
    -36 + b * (246 + 18 * quiff + ridge - 32 * taper + rear * (17 - 55 * ease((t - 1.61) / 0.86))) * radial
  const crease =
    bell(x - 267, 36) * 4 -
    bell(x - 190, 47) * 13 -
    bell(x - 324, 40) * 9 +
    3.4 * sin(0.062 * x + 0.02 * z) +
    2.2 * sin(0.115 * x - 0.037 * z) -
    9 * bell(x - 178, 17) * bell(z - 26, 49)
  const height = 40 + (crease + ridge * 1.3) * ease((1.1 - top) / 0.5) + 28 * ease((-b + 0.15) * radial)
  const y = mix(height, 178, 1 - cos((top * PI) / 2)) + side * 206
  return [x, y, z - 31 * ease((b - 0.56) / 0.44) * ease((y - 116) / 83)]
}
// Calibrate with the near-facing regions of each view. Blend by surface direction
// so no colour band is clamped to a single scanline across the top.
function sample(pixels, x, y, channel) {
  const i = Math.floor(x),
    j = Math.floor(y)
  const base = 4 * ((180 + j) * 1122 + 312 + i) + channel
  const row = 1122 * 4
  return mix(
    mix(pixels[base], pixels[base + 4], x - i),
    mix(pixels[base + row], pixels[base + row + 4], x - i),
    y - j,
  )
}
export function hairline(x, b) {
  return (
    197 +
    20 * ease((abs(x - 259) - 108) / 55) +
    139 * ease((0.78 - b) / 0.355) +
    30 * bell(b - 0.36, 0.129) +
    67 * ease((0.16 - b) / 0.46) +
    93 * ease((-b - 0.13) / 0.55)
  )
}
// Continuous short hair field over the inferred occiput. Evaluate in head
// coordinates so the crown and both sides share the same growth direction.
// Stitch overlapping, offset swatches of the photographed short hair.
// Sampling the same world-space field avoids seams at the nape.
const hash = (x, y) => 0.5 + 0.5 * sin(327.41 * x + 83.27 * y + sin(19 * x + 37 * y) * 152)
export function backTone(x, y, z, view) {
  const a = Math.atan2(x - 254, -z - 28)
  const length = y + 0.46 * z
  const u = (202 * a + 9 * sin(0.023 * length + 4 * a) + 3 * sin(0.057 * length + 9 * a)) / 46
  const v = (length + 14 * sin(a * 5)) / 49
  const i = Math.floor(u),
    j = Math.floor(v)
  let color = 0
  for (let di = 0; di < 2; di++)
    for (let dj = 0; dj < 2; dj++) {
      const m = i + di,
        n = j + dj
      const dx = u - m,
        dy = v - n
      const weight = ease(1 - abs(dx)) * ease(1 - abs(dy))
      const tx = 89 + 27 * hash(m, n) + 44 * dx - 12 * dy
      const ty = 254 + 36 * hash(n + 12, m) + 51 * dy + 8 * dx
      color += weight * sample(view, tx, ty, 0)
    }
  return (
    75 +
    0.92 * (color - 80) +
    3 * sin(7 * u + v) +
    4 * sin(119 * u + 3 * v + 2 * sin(23 * u + v)) +
    9 * ease((220 - y) / 125)
  )
}
// Orthographic rear camera. The view reverses the horizontal axis.
// Keep both skull and crown in the same chart through their overlap.
export function rearPixel(image, x, y, k) {
  // Compress coordinates near the back silhouette before the image reaches
  // the ears. A soft shoulder keeps the hair direction continuous.
  const limit = 218 - 46 * ease((y - 210) / 149) - 33 * ease((y - 358) / 144)
  const dx = (254 - x) * (0.99 - 0.13 * ease((148 - y) / 92))
  const u =
    249 +
    Math.sign(dx) *
      (abs(dx) < limit - 34 ? abs(dx) : limit - 34 + 34 * Math.tanh((abs(dx) - limit + 34) / 34))
  const v = y - 15 * ease((452 - y) / 272) + 0.0032 * (u - 249) ** 2 * ease((139 - y) / 92)
  return sample(image.data, u, v, k)
}
function atlas(front, views, details) {
  const c = document.createElement('canvas')
  c.width = 3072
  c.height = 896
  const ctx = c.getContext('2d'),
    image = ctx.createImageData(c.width, c.height)
  for (let u = 0; u < c.width; u++) {
    const theta = (u / (c.width - 1) - 0.5) * 2 * PI,
      b = cos(theta),
      s = sin(theta) > 0 ? 1 : -1
    const view = views[s === 1 ? 1 : 0]
    for (let v = 0; v < c.height; v++) {
      const t = (v / (c.height - 1)) * 2.76
      const [x, y, z] = surface(theta, t)
      const side = ease((0.84 - b) / 0.59)
      // The top of each tuft receives samples from higher up the quiff, away
      // from the studio wall in the original portraits.
      const fx = 256 + (x - 256) * (0.972 - 0.082 * ease((94 - y) / 63))
      const fy =
        y +
        ease((115 - y) / 75) * (24 + 7 * sin(0.045 * x) - 0.059 * z) +
        0.45 * max(0, abs(x - 260) - 145) * ease((170 - y) / 70)
      const horizontal = s * (x - 256) * 0.758 - 0.69 * z + 259
      const rear = ease((horizontal - 445) / 76)
      const clip = 485 - 70 * ease((202 - y) / 150) - 29 * ease((y - 282) / 89)
      const sx = clip - Math.hypot(12, horizontal - clip) + 3
      const temple = ease((y - 218) / 106)
      const templeX = 360 + 171 * (0.43 - b)
      const projected = templeX < 449 ? templeX : 449 - (templeX - 449) * 0.71
      const sideX = mix(sx, projected, temple)
      const tx = s === 1 ? sideX : 510 - sideX
      const ty =
        y +
        ease((146 - y) / 101) * (36 + sin(0.033 * x) * 10 - 0.065 * z) +
        rear * 6 -
        49 * temple * ease((0.44 - b) / 0.5)
      const out = (v * c.width + u) * 4
      const light = 1 - 0.18 * ease(-b) + 0.03 * sin(16 * theta + t * 5)
      const w = max(temple, side) * ease((abs(x - 258) + 0.8 * max(0, -z) - 45) / 105)
      for (let k = 0; k < 3; k++) {
        const from = sample(front, fx, fy, k)
        const to = sample(view, tx, ty, k)
        image.data[out + k] = mix(from, to, w) * light
      }
      const fade = max(ease((-b + 0.26) / 0.75) * ease((t - 0.04) / 0.31), 0.71 * ease((0.5 - t) / 0.39))
      const tone = fade ? backTone(x, y, z, views[0]) : 0
      for (let k = 0; k < 3; k++)
        image.data[out + k] = mix(image.data[out + k], tone * [1, 0.683, 0.475][k], fade)
      const rearWeight = details.rear ? ease((-b + 0.1) / 0.63) * ease((-z - 43) / 88) : 0
      const frontWeight = details.quiff ? ease((b - 0.35) / 0.42) * ease((235 - y) / 58) : 0
      const sideWeight =
        s === 1 && details.sweep
          ? bell(b - 0.28, 0.36) * ease((266 - ty) / 66) * ease((sideX - 116) / 104)
          : 0
      for (let k = 0; k < 3; k++) {
        if (frontWeight) {
          const q = details.quiff
          const offset =
            4 *
            (Math.round(((fx * 0.73 + 7) * q.width) / 390) +
              q.width * Math.round(((fy * 0.73 + 1) * q.width) / 390))
          image.data[out + k] = mix(image.data[out + k], q.data[offset + k], frontWeight * 0.92)
        }
        if (sideWeight) {
          const q = details.sweep
          const offset =
            4 *
            (Math.round(((sideX * 0.643 + 39) * q.width) / 390) +
              q.width * Math.round(((ty * 0.64 + 1) * q.width) / 390))
          image.data[out + k] = mix(image.data[out + k], q.data[offset + k], sideWeight * 0.82)
        }
        if (rearWeight)
          image.data[out + k] = mix(
            image.data[out + k],
            rearPixel(details.rear, x, y, k) * 1.045,
            rearWeight,
          )
      }
      const bound = hairline(x, b) - 56 * bell(b - 0.46, 0.31)
      image.data[out + 3] =
        255 *
        ease((bound + 9 + 7 * sin(theta * 187 + 0.14 * y) + 4 * sin(371 * theta) - y) / 67) *
        (1 - ease((-b - 0.1) / 0.44) * ease((y - 369) / 128))
    }
  }
  ctx.putImageData(image, 0, 0)
  const texture = new T.CanvasTexture(c)
  texture.colorSpace = T.SRGBColorSpace
  texture.anisotropy = 8
  return texture
}
export function hair(skull, front, views, details) {
  const p = [],
    uv = [],
    idx = [],
    nu = 288,
    nv = 100
  for (let j = 0; j <= nv; j++)
    for (let i = 0; i <= nu; i++) {
      const u = i / nu,
        v = j / nv
      const theta = (u - 0.5) * 2 * PI
      const [x] = surface(theta, 1)
      const end = 1 + (hairline(x, cos(theta)) + 17 - 178) / 206
      const t = v * end
      const strandRoot = surface(theta, t)
      // Sink the cut edge into the skull behind the feathered hairline.
      const inset = ease((t - end + 0.21) / 0.21)
      strandRoot[0] -= sin(theta) * inset * 32
      strandRoot[2] -= cos(theta) * inset * 90
      p.push(...point(strandRoot))
      uv.push(u, 1 - t / 2.76)
      const k = j * (nu + 1) + i
      if (j && i) idx.push(k - nu - 2, k - 1, k, k - nu - 2, k, k - nu - 1)
    }
  const geo = new T.BufferGeometry()
  geo.setIndex(idx)
  geo.setAttribute('position', new T.Float32BufferAttribute(p, 3))
  geo.setAttribute('uv', new T.Float32BufferAttribute(uv, 2))
  geo.computeVertexNormals()
  const hairMesh = new T.Mesh(
    geo,
    new T.MeshStandardMaterial({
      map: atlas(front, views, details),
      alphaTest: 0.015,
      transparent: true,
      roughness: 0.81,
      depthWrite: false,
      side: T.DoubleSide,
    }),
  )
  hairMesh.name = 'Swept crown'
  skull.add(hairMesh)
  return [hairMesh, strands(skull), locks(skull)]
}

// Group flyaways into curved tufts with individually tapered, swept ribbons.
// Fixed seeds keep all views and the animated GLB on exactly the same groom.
function strands(skull) {
  let seed = 92811
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647
  const rand = () => rnd() * 2 - 1
  const pos = [],
    colors = [],
    indices = []
  function tuft(theta, t, da, dt, count, height, size, swirl) {
    const start = rand() * PI
    const warmth = rand()
    for (let n = 0; n < count; n++) {
      const phase = start + rand() * 0.45
      const shift = rand() * 0.067,
        y = rand() * 0.046
      const offset = height * (0.72 + 0.51 * rnd()) + (n === 0 ? 9 : 0)
      const tint = rnd(),
        tone = rand()
      const width = (0.54 + 0.67 * rnd()) * size
      const lean = rand() * 0.086
      const length = 0.8 + 0.41 * rnd()
      const total = 20
      const trail = []
      for (let k = 0; k <= total; k++) {
        const f = k / total,
          r = f * length
        const a = theta + shift + da * r + swirl * sin(2 * PI * r + phase) + lean * f
        const b = max(0.035, t + y + dt * r + 0.034 * sin(r * PI * 2 + phase))
        const p = surface(a, b)
        const h = sin(PI * f) * offset - 3.8 + sin(3 * PI * f + phase) * 2.8
        const normal = new T.Vector3(sin(a) * min(b, 1), -max(0, 1 - b * b), cos(a) * min(b, 1)).normalize()
        const center = new T.Vector3(...p).addScaledVector(normal, h)
        trail.push(center)
      }
      for (let k = 0; k <= total; k++) {
        const f = k / total
        const v = trail[min(total, k + 1)]
          .clone()
          .sub(trail[max(0, k - 1)])
          .normalize()
        const edge = v.clone().cross(new T.Vector3(sin(theta) * 0.54, 0.28, 1))
        if (edge.length() < 0.2) edge.crossVectors(v, new T.Vector3(0, 1, 0))
        edge.normalize().multiplyScalar(0.5 * width * pow(sin(PI * f), 0.54))
        const i = pos.length / 3
        const sheen = pow(max(0, sin(2 * PI * f + phase)), 3)
        const lum = clamp(0.54 * tint + 0.24 + 0.15 * tone + 0.22 * sheen + 0.09 * warmth)
        const c = new T.Color().setRGB(
          (45 + 116 * lum) / 255,
          (26 + 92 * lum) / 255,
          (16 + 72 * lum) / 255,
          T.SRGBColorSpace,
        )
        for (const sign of [-1, 1]) {
          pos.push(...point(trail[k].clone().addScaledVector(edge, sign).toArray()))
          colors.push(c.r, c.g, c.b)
        }
        if (k) indices.push(i - 2, i - 1, i, i - 1, i + 1, i)
      }
    }
  }
  for (let i = 0; i < 31; i++) {
    const a = rand() * 1.45
    tuft(a, 0.72 + rnd() * 0.36, 0.13 + rand() * 0.32, -0.48 - rnd() * 0.25, 5, 6 + rnd() * 13, 0.85, 0.085)
  }
  for (let i = 0; i < 71; i++) {
    const a = rand() * PI
    tuft(a, 0.2 + 0.55 * rnd(), rand() * 0.95, -0.25 + 0.38 * rnd(), 4, 6 + 11 * rnd(), 0.84, 0.12)
  }
  for (const sign of [-1, 1]) {
    for (let i = 0; i < 41; i++) {
      const t = 0.75 + rnd() * 0.95
      tuft(
        sign * ((t < 1.15 ? 0.99 : 1.24) + rnd() * 0.68),
        t,
        sign * (0.25 + rnd() * 0.36),
        -0.13 + rnd() * 0.26,
        4,
        (t < 1.2 ? 8 : 4) + rnd() * (t < 1.2 ? 9 : 4),
        0.93,
        t < 1.2 ? 0.084 : 0.03,
      )
    }
  }
  for (let i = 0; i < 84; i++) {
    const a = PI + rand() * 1.31
    const t = 0.58 + rnd() * 1.38
    tuft(a, t, rand() * 0.14, 0.19 + rnd() * 0.15, 5, 3 + rnd() * 5, 0.82, 0.036)
  }
  // Local curls along the part and the two front ridges.
  for (let i = 0; i < 13; i++) {
    const theta = (i % 2 === 0 ? -1 : 1) * (0.35 + 0.58 * rnd())
    tuft(theta, 0.37 + 0.11 * rand(), 0.41 * rand(), -0.215, 6, 12 + 10 * rnd(), 0.99, 0.16)
  }
  const geo = new T.BufferGeometry()
  geo.setIndex(indices)
  geo.setAttribute('position', new T.Float32BufferAttribute(pos, 3))
  geo.setAttribute('color', new T.Float32BufferAttribute(colors, 3))
  const fibers = new T.Mesh(
    geo,
    new T.MeshBasicMaterial({
      vertexColors: true,
      side: T.DoubleSide,
      transparent: true,
      opacity: 0.33,
      depthWrite: false,
    }),
  )
  fibers.name = 'Crown and temple strands'
  fibers.renderOrder = 2
  skull.add(fibers)
  return fibers
}

// Curved hair cards follow the head surface. Each tile contains a bundle of
// fine strands at different lengths, with gaps for the layers underneath.
function locks(skull) {
  let seed = 97243
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647
  const signed = () => 2 * random() - 1
  const c = document.createElement('canvas')
  c.width = 1024
  c.height = 512
  const pen = c.getContext('2d')
  for (let tile = 0; tile < 8; tile++) {
    for (let i = 0; i < 44; i++) {
      const center = signed()
      const x = tile * 128 + 64 + center * 52
      const tint = 0.31 + 0.68 * random()
      const lum = 43 + 212 * tint
      const tip = 502 - random() * 153 - 63 * abs(center)
      const wave = signed() * 8
      pen.strokeStyle = 'rgba(' + lum + ',' + lum + ',' + lum + ',' + (0.38 + 0.55 * random()) + ')'
      pen.lineWidth = 0.9 + random() * 1.85
      pen.beginPath()
      pen.moveTo(x - 9 * center, 0)
      pen.bezierCurveTo(x + wave, tip * 0.42, x - wave, tip * 0.77, x - 6 * center + wave, tip)
      pen.stroke()
    }
  }
  const tex = new T.CanvasTexture(c)
  tex.colorSpace = T.SRGBColorSpace
  tex.anisotropy = 8
  const pos = [],
    uv = [],
    colors = [],
    indices = []
  function lock(a, t, da, dt, width, height, bend, light) {
    const tile = Math.floor(random() * 8)
    const phase = random() * PI * 2
    const steps = 14,
      across = 4
    const tone = light * (0.64 + 0.45 * random())
    for (let j = 0; j <= steps; j++) {
      const f = j / steps
      const theta = a + da * f + bend * sin(PI * f)
      const s = max(0.048, t + dt * f + 0.03 * sin(2 * PI * f + phase))
      const normal = new T.Vector3(
        sin(theta) * min(s, 1),
        -max(0, 1 - s * s),
        cos(theta) * min(s, 1),
      ).normalize()
      const p = new T.Vector3(...surface(theta, s))
      const dir = new T.Vector3(
        ...surface(
          theta + 0.02 * (da + PI * bend * cos(PI * f)),
          s + 0.02 * (dt + 0.19 * cos(2 * PI * f + phase)),
        ),
      )
        .sub(p)
        .normalize()
      const lateral = dir.cross(normal).normalize()
      const glow = 0.79 + 0.19 * sin(PI * f) + 0.17 * sin(PI * f * 2 + phase)
      for (let i = 0; i <= across; i++) {
        const q = (2 * i) / across - 1
        const h =
          -3 -
          52 * ease((s - 0.8) / 0.3) * ease((cos(theta) - 0.52) / 0.37) * (1 - ease(f / 0.39)) +
          sin(PI * f * 0.95) * (height + 3 - 3 * q * q)
        const v = p
          .clone()
          .addScaledVector(lateral, q * width * (1 - 0.55 * f * f))
          .addScaledVector(normal, h)
        const lum = tone * glow * (1 - 0.23 * q * q)
        const color = new T.Color().setRGB(0.67 * lum, 0.48 * lum, 0.35 * lum, T.SRGBColorSpace)
        const k = pos.length / 3
        pos.push(...point(v.toArray()))
        uv.push((tile + i / across) / 8, 1 - f)
        colors.push(color.r, color.g, color.b)
        if (i && j) indices.push(k - 6, k - 1, k, k - 6, k, k - 5)
      }
    }
  }
  // Front quiff, swept temples and shorter growth towards the nape.
  for (let i = 0; i < 92; i++) {
    const a = signed() * 1.14
    lock(
      a,
      0.84 + 0.13 * signed(),
      0.18 + 0.19 * signed(),
      -0.41 - 0.24 * random(),
      6 + random() * 8,
      3 + random() * 7,
      0.078 * signed(),
      1.06,
    )
  }
  for (const sign of [-1, 1])
    for (let i = 0; i < 162; i++) {
      const t = 0.62 + random() * 1.12
      const a = sign * (1.08 + 0.86 * random() + 0.23 * (t - 1))
      lock(
        a,
        t,
        sign * (0.32 + random() * 0.38),
        -0.22 + 0.39 * random(),
        6 + random() * 8,
        3 + 5 * random(),
        0.048 * signed(),
        0.88,
      )
    }
  for (let i = 0; i < 640; i++) {
    const a = PI + signed() * 1.27,
      t = 0.34 + random() * 1.84
    lock(
      a,
      t,
      0.09 + 0.23 * signed(),
      0.29 + 0.29 * random(),
      7 + 9 * random(),
      3 + 6 * random(),
      0.09 * signed(),
      0.81,
    )
  }
  const geo = new T.BufferGeometry()
  geo.setIndex(indices)
  geo.setAttribute('position', new T.Float32BufferAttribute(pos, 3))
  geo.setAttribute('uv', new T.Float32BufferAttribute(uv, 2))
  geo.setAttribute('color', new T.Float32BufferAttribute(colors, 3))
  const cards = new T.Mesh(
    geo,
    new T.MeshBasicMaterial({
      map: tex,
      side: T.DoubleSide,
      vertexColors: true,
      alphaTest: 0.012,
      transparent: true,
      depthWrite: false,
      opacity: 0.255,
      forceSinglePass: true,
    }),
  )
  cards.renderOrder = 1
  cards.name = 'Layered combed locks'
  skull.add(cards)
  return cards
}
