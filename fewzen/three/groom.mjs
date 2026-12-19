import { T } from './graphics.mjs'
import { surface, hairline } from './hair.mjs'

const { sin, cos, PI, abs, max, min } = Math
const clamp = (x) => min(1, max(0, x))
const V = T.Vector3
const unit = 1 / 244
const seedStream = (seed) => () => (seed = (seed * 16807) % 2147483647) / 2147483647
const local = ([x, y, z]) => new V(x - 254, 422 - y, z).multiplyScalar(unit)

// One indexed mesh per region. Parallel transport the triangular cross
// sections to keep the taper continuous even as curls turn past vertical.
function fibres(count, steps, name, make, face = null, sway = false) {
  const per = (steps + 1) * 3,
    size = per * count * 3
  const xyz = new Float32Array(size),
    color = new Float32Array(size),
    normal = new Float32Array(size)
  const index = new Uint32Array(count * steps * 18)
  const g = new T.BufferGeometry()
  const anchors = [],
    swing = sway ? new Float32Array(size) : null
  const tangent = new V(),
    across = new V(),
    up = new V()
  const tint = new T.Color()
  let idx = 0
  for (let i = 0; i < count; i++) {
    const { path, radius, rgb, root, flex = 0 } = make(i, steps)
    if (face) anchors.push(root)
    tint.setRGB(...rgb.map((c) => c / 255), T.SRGBColorSpace)
    for (let j = 0; j <= steps; j++) {
      const t = j / steps,
        center = path[j]
      tangent.subVectors(path[min(steps, j + 1)], path[max(0, j - 1)]).normalize()
      if (j === 0) across.set(0, 1, 0)
      if (abs(across.dot(tangent)) > 0.98) across.set(0, 0, 1)
      if (abs(across.dot(tangent)) > 0.98) across.set(1, 0, 0)
      up.crossVectors(tangent, across).normalize()
      across.crossVectors(up, tangent).normalize()
      const r = radius * unit * (1 - 0.93 * t ** 1.8)
      const light = 0.54 + 0.54 * Math.sqrt(t)
      const first = per * i + 3 * j
      for (let k = 0; k < 3; k++) {
        const a = (first + k) * 3,
          cs = cos((k * 2 * PI) / 3),
          sn = sin((k * 2 * PI) / 3)
        for (let d = 0; d < 3; d++) {
          normal[a + d] = cs * across.getComponent(d) + sn * up.getComponent(d)
          xyz[a + d] = center.getComponent(d) + r * normal[a + d]
        }
        if (swing) swing[a] = flex * unit * t * t
        color[a] = tint.r * light
        color[a + 1] = tint.g * light
        color[a + 2] = tint.b * light
        if (j < steps) {
          const l = first + k,
            b = first + ((k + 1) % 3)
          index[idx++] = l
          index[idx++] = b
          index[idx++] = l + 3
          index[idx++] = b
          index[idx++] = b + 3
          index[idx++] = l + 3
        }
      }
    }
  }
  g.setAttribute('position', new T.BufferAttribute(xyz, 3))
  g.setAttribute('normal', new T.BufferAttribute(normal, 3))
  g.setAttribute('color', new T.BufferAttribute(color, 3))
  g.setIndex(new T.BufferAttribute(index, 1))
  g.morphTargetsRelative = true
  const sources = []
  function target(name, values) {
    const attr = new T.BufferAttribute(values, 3)
    attr.name = name
    g.morphAttributes.position ??= []
    g.morphAttributes.position.push(attr)
  }
  if (swing) target('tipSway', swing)
  if (face) {
    // Apply the same barycentric combination of each facial morph to all
    // rings of a fibre. Its root stays fixed and its length is preserved.
    const base = face.geometry.attributes.position.array
    for (const [key, id] of Object.entries(face.morphTargetDictionary)) {
      const pose = face.geometry.morphAttributes.position[id].array
      let peak = 0
      const delta = new Float32Array(size)
      for (let i = 0; i < count; i++) {
        const { tri, w } = anchors[i]
        for (let d = 0; d < 3; d++) {
          let value = 0
          for (let j = 0; j < 3; j++) {
            const k = 3 * tri[j] + d
            value += w[j] * (pose[k] - base[k])
          }
          peak = max(peak, abs(value))
          for (let j = 0; j < per; j++) delta[(i * per + j) * 3 + d] = value
        }
      }
      if (peak < 0.00001) continue
      sources.push(id)
      target(key, delta)
    }
  }
  const mesh = new T.Mesh(
    g,
    new T.MeshStandardMaterial({
      vertexColors: true,
      roughness: face ? 0.7 : 0.56,
      side: T.DoubleSide,
      transparent: true,
      forceSinglePass: true,
      opacity: face ? (name === 'Eyebrows' ? 0.42 : name === 'Vellus' ? 0.22 : 0.37) : 0.21,
    }),
  )
  mesh.renderOrder = 3
  mesh.name = name
  mesh.userData.strands = count
  mesh.castShadow = true
  return {
    mesh,
    update(s) {
      if (swing) mesh.morphTargetInfluences[0] = s
      if (face) sources.forEach((id, k) => (mesh.morphTargetInfluences[k] = face.morphTargetInfluences[id]))
    },
  }
}

// Follow the swept front, crown whorl, clipped sides and descending nape.
// Neighbouring fibres share a guide, with smaller variations within a lock.
function scalp(rand, count, steps, extra) {
  let guide
  return fibres(
    count,
    steps,
    'Scalp fibres',
    (i, n) => {
      if (i % 8 === 0) {
        const a = (rand() * 2 - 1) * PI
        const end =
          1 + (hairline(surface(a, 1)[0], cos(a)) - 206 - 58 * clamp(1 - abs(cos(a) - 0.47) / 0.29)) / 206
        const t = 0.13 + (end - 0.13) * rand() ** 0.78
        const long = clamp((1.28 - t) / 0.44) * clamp(0.82 + cos(a) * 0.55)
        const phase = rand() * 2 * PI
        const da = long * (0.12 + 0.21 * sin(6 * a + 3 * t)) + (1 - long) * 0.083 * Math.sign(a)
        const dt = (0.076 + 0.065 * rand()) * (1 - long) - (0.24 + 0.17 * rand()) * long
        const height = 5 + rand() * 3 + long * (1 + rand() * 6)
        guide = { a, t, long, da, dt, height, phase, end, tint: rand() ** 1.6 }
      }
      const { a, t, long, da, dt, height, phase, end, tint } = guide
      const s = (rand() - 0.5) * 0.119,
        offset = (rand() - 0.5) * 0.083
      const path = [],
        len = 0.81 + 0.29 * rand(),
        wave = phase + 0.19 * rand()
      const lift = height * (0.72 + 0.45 * rand())
      for (let k = 0; k <= n; k++) {
        const f = k / n,
          q = f * len
        const curl = sin(q * 5.5 + wave) - sin(wave)
        const u = a + s * (1 - 0.54 * sin(PI * f)) + da * q + (0.007 + 0.104 * long) * curl
        const v = max(
          0.08,
          min(end + 0.024, t + offset + dt * q + 0.064 * long * (cos(5.5 * q + wave) - cos(wave))),
        )
        const normal = new V(sin(u) * min(1, v), max(0, 1 - v * v), cos(u) * min(1, v)).normalize()
        const h =
          -2.25 +
          lift * (0.68 + 0.32 * min(1, v)) * sin(PI * f * 0.96) +
          long * 2.8 * sin(PI * f * 3) * cos(phase)
        path.push(local(surface(u, v)).addScaledVector(normal, h * unit))
      }
      const base = 41 + tint * 81 + rand() * 24 + long * 11
      return {
        path,
        radius: (extra ? 0.094 : 0.135) + rand() * 0.11,
        rgb: [base, base * 0.68, base * 0.47],
        flex: long * (2 + rand() * 4),
      }
    },
    null,
    true,
  )
}

// Anchor the cropped nape onto the actual posterior panels below the crown.
function nape(rand, sides, count) {
  return fibres(count, 3, 'Nape fibres', (i, n) => {
    const side = i % 2 ? 1 : -1
    const panel = sides[side === 1 ? 1 : 0].geometry.attributes.position
    const row = 7 + rand() * 22.98,
      col = 55 + rand() * (39 + 0.56 * row + 4 * rand())
    const sample = (u, v) => {
      v = min(29.999, v)
      const x = Math.floor(u),
        y = Math.floor(v),
        k = y * 217 + x
      const at = (j) => new V().fromBufferAttribute(panel, j)
      return at(k)
        .lerp(at(k + 1), u - x)
        .lerp(at(k + 217).lerp(at(k + 218), u - x), v - y)
    }
    const start = sample(col, row)
    const normal = new V(start.x * 1.35, 0.12, start.z + 0.19).normalize()
    const path = [],
      length = 1 + rand() * 3,
      drift = (rand() - 0.43) * 0.9
    for (let j = 0; j <= n; j++) {
      const f = j / n
      path.push(
        sample(col + length * f, row + drift * f).addScaledVector(
          normal,
          (-0.3 + 3.8 * sin(PI * f * 0.86)) * unit,
        ),
      )
    }
    const tone = 46 + rand() * 75
    return { path, radius: 0.13 + rand() * 0.16, rgb: [tone, tone * 0.68, tone * 0.44] }
  })
}

// Accelerate root placement in the rest portrait, then retain the original
// triangle indices and weights for animation and GLB export.
function binder(face) {
  const g = face.geometry,
    ids = g.index.array,
    p = g.attributes.position
  const points = Array.from({ length: p.count }, (_, i) => new V().fromBufferAttribute(p, i))
  const cells = new Map()
  const cell = (x) => Math.floor(x * 16)
  for (let i = 0; i < ids.length; i += 3) {
    const tri = [ids[i], ids[i + 1], ids[i + 2]]
    const [a, b, c] = tri.map((j) => points[j])
    const det = (b.y - c.y) * (a.x - c.x) + (c.x - b.x) * (a.y - c.y)
    if (abs(det) < 1e-9) continue
    const item = { tri, a, b, c, det }
    for (let y = cell(min(a.y, b.y, c.y)); y <= cell(max(a.y, b.y, c.y)); y++)
      for (let x = cell(min(a.x, b.x, c.x)); x <= cell(max(a.x, b.x, c.x)); x++) {
        const key = x + y * 100
        if (!cells.has(key)) cells.set(key, [])
        cells.get(key).push(item)
      }
  }
  return (px, py) => {
    const x = (px - 254) * unit,
      y = (422 - py) * unit
    for (const { tri, a, b, c, det } of cells.get(cell(x) + 100 * cell(y)) || []) {
      const u = ((b.y - c.y) * (x - c.x) + (c.x - b.x) * (y - c.y)) / det
      const v = ((c.y - a.y) * (x - c.x) + (a.x - c.x) * (y - c.y)) / det
      if (u < 0 || v < 0 || u + v > 1) continue
      const normal = new V().crossVectors(b.clone().sub(a), c.clone().sub(a)).normalize()
      if (normal.z < 0) normal.negate()
      return { tri, w: [u, v, 1 - u - v], p: new V(x, y, u * a.z + v * b.z + (1 - u - v) * c.z), normal }
    }
  }
}
function facial(rand, bind, face, kind, count) {
  const brow = kind === 'Eyebrows',
    fine = kind === 'Vellus'
  return fibres(
    count,
    brow ? 5 : fine ? 1 : 2,
    kind,
    (i, n) => {
      let root, dx, dy, length, height, radius, rgb, curve
      for (let tries = 0; !root && tries < 1000; tries++) {
        const side = i % 2 ? 1 : -1
        const noise = rand() + rand() - 1
        if (brow) {
          const u = rand() ** 1.1
          const x = 253 + side * (37 + 108 * u)
          const y =
            (side > 0 ? 357 : 351) - 13 * sin(PI * u) + noise * (13 - 5 * u) + u * (side > 0 ? 3 : -1)
          root = bind(x, y)
          dx = side * 0.25 + (1.28 * u + 0.28 * rand())
          dy = 0.95 - 1.55 * u + noise * 0.51
          curve = (rand() - 0.4) * 3
          length = (7 + rand() * 11) * (1 - 0.28 * u)
          height = 1.3 + rand() * 2.4
          radius = 0.14 + 0.14 * rand()
          const tone = 46 + rand() * 78
          rgb = [tone, tone * 0.69, tone * 0.47]
        } else {
          const x = 249 + side * rand() * 182,
            y = (fine ? 412 : 466) + rand() * (fine ? 175 : 229)
          const d = abs(x - 248)
          const lip = d < 81 && y > 542 + 0.13 * d && y < 610 - 0.37 * d
          if (lip) continue
          const moustache = d < 72 && y > 518 - 0.08 * d && y < 548 + 0.12 * d
          const chin = y > 609 && d < 81
          if (fine) {
            if (d < 56 || y > 587 - 0.48 * d) continue
          } else {
            const top = 627 - 0.93 * d + 10 * sin(0.037 * d)
            if (!moustache && !chin && y < top) continue
            if ((moustache && rand() > 0.48) || (chin && y < 636 && d > 25 && rand() < 0.65)) continue
            if (!moustache && !chin && rand() > clamp(0.19 + (y - top) / 87)) continue
          }
          root = bind(x, y)
          dx = (moustache ? 0.61 : chin ? 0.14 : -0.38) * side + noise * 0.69
          dy = -1 + 0.48 * noise
          length = (fine ? 1.4 : moustache ? 2 : 2.6) * (0.6 + rand())
          height = (fine ? 0.95 : moustache ? 1.4 : 2.25) * (0.6 + rand())
          radius = fine ? 0.048 + rand() * 0.047 : 0.105 + rand() * 0.12
          curve = 0.15 * noise
          const tone = fine ? 195 + rand() * 49 : 66 + rand() * 92
          rgb = [tone, tone * (fine ? 0.81 : 0.7), tone * (fine ? 0.66 : 0.49)]
        }
      }
      if (!root) throw Error('Could not attach ' + kind)
      const { p, normal } = root
      const along = new V(dx, dy, 0)
      along.addScaledVector(normal, -along.dot(normal)).normalize()
      const perpendicular = new V().crossVectors(normal, along)
      const path = []
      for (let k = 0; k <= n; k++) {
        const f = k / n
        const lift = height * (f + (brow ? 0.56 : 0.1) * sin(f * PI))
        path.push(
          p
            .clone()
            .addScaledVector(along, unit * length * f)
            .addScaledVector(normal, unit * (lift - 0.15))
            .addScaledVector(perpendicular, unit * curve * sin(f * PI)),
        )
      }
      return { root, path, radius, rgb }
    },
    face,
  )
}

export function strandGroom(skull, face, sides) {
  const bind = binder(face)
  const layers = []
  function layer(extra) {
    const rand = seedStream(extra ? 65837 : 27463)
    const parts = [
      scalp(rand, extra ? 26000 : 8000, extra ? 11 : 9, extra),
      nape(rand, sides, extra ? 5000 : 1000),
      facial(rand, bind, face, 'Eyebrows', extra ? 600 : 520),
      facial(rand, bind, face, 'Beard', extra ? 5600 : 3400),
      facial(rand, bind, face, 'Vellus', extra ? 3800 : 1400),
    ]
    for (const { mesh } of parts) {
      mesh.userData.coverage = mesh.material.opacity
      if (extra) mesh.name += ' HQ'
      skull.add(mesh)
    }
    layers.push(parts)
  }
  layer(false)
  let cinema = false,
    hidden = false,
    showing = false
  function refresh() {
    layers.forEach((parts, i) =>
      parts.forEach(({ mesh }) => {
        mesh.visible = !hidden && (i === 0 || cinema)
        mesh.material.opacity = showing ? 0.94 : mesh.userData.coverage
      }),
    )
  }
  const motion = [{ sway: 0 }, { sway: 0 }]
  return {
    quality(high) {
      if (high && layers.length === 1) layer(true)
      cinema = high
      refresh()
      return layers
        .slice(0, high ? 2 : 1)
        .flat()
        .reduce((n, p) => n + p.mesh.userData.strands, 0)
    },
    hide(value, inspect) {
      hidden = value
      showing = inspect
      refresh()
    },
    tracks() {
      return layers
        .slice(0, cinema ? 2 : 1)
        .flat()
        .map((p) => p.mesh)
    },
    update(t, yaw, capture) {
      const state = motion[capture ? 1 : 0]
      let { lastTime, lastYaw, sway } = state
      const dt = t - lastTime
      if (dt > 0 && dt < 0.15) {
        const speed = clamp(0.5 - ((yaw - lastYaw) / dt) * 0.46) * 2 - 1
        sway += (speed - sway) * (1 - Math.exp(-dt / 0.092))
      } else if (dt !== 0 || lastYaw !== yaw) sway = 0
      Object.assign(state, { lastTime: t, lastYaw: yaw, sway })
      for (const parts of layers) for (const part of parts) if (part.mesh.visible) part.update(sway)
    },
  }
}
