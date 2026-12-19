import { T } from './graphics.mjs'
const { abs, sin, cos, PI, max, min } = Math
const soft = (x) => max(0, min(1, x))
const curve = (x, r) => Math.exp(-((x / r) ** 2))

// Individually rounded crowns, batched into one draw call per arch.
// Coordinates are portrait pixels. The two arches share a bite plane.
export function dentalRig({ skull, add, patch, material, hinge, controls }) {
  for (const lower of [false, true]) {
    const label = lower ? 'Lower' : 'Upper',
      direction = lower ? -1 : 1
    const widths = lower ? [13, 14, 13, 11, 9] : [20.5, 14.5, 12, 10, 8]
    const channels = lower ? { hinge } : {}
    const depth = (x) => (lower ? 129 : 137) - 0.009 * x * x
    const shift = (x, y, z, o) => {
      const j = o.hinge || 0
      return [247 + x, y + 22 * j, z - 11 * j]
    }
    const faces = [],
      crowns = [],
      n = 24,
      rows = 14
    for (const side of [-1, 1]) {
      let edge = 0.12
      for (const [k, w] of widths.entries()) {
        const cx = side * (edge + w / 2)
        const base = crowns.length
        for (let j = 0; j <= rows; j++) {
          // Cross-sections taper at the gum line and roll under at the biting edge.
          const v = j / rows,
            cap = Math.sqrt(max(0, 1 - soft((v - 0.81) / 0.19) ** 2))
          for (let i = 0; i < n; i++) {
            const a = (2 * PI * i) / n
            const q = Math.sign(sin(a)) * abs(sin(a)) ** 0.54
            const front = Math.sign(cos(a)) * abs(cos(a)) ** 0.7
            const x =
              cx + q * (w / 2 - 0.09) * (0.8 + 0.2 * sin((min(1, v * 1.5) * PI) / 2)) * (0.84 + 0.16 * cap)
            const cusp = (k === 2 ? 3.1 : k > 2 ? 1.85 : 0.62) * q * q
            const tip = lower ? 580.4 + 1.3 * k : 575.6 - [0, 2.8, 2.3, 4.5, 6.2][k]
            const h = lower ? 15 : 21
            const y = tip + direction * ((v - 1) * h - cusp + 0.36 * sin(cx) + q * 0.28 * side)
            const z = depth(x) - 4.3 + 4.4 * front * cap + 0.9 * sin(v * PI) - 1.2 * (1 - v) ** 3
            const light =
              (lower ? 0.24 : 0.64) *
              (1 - 0.9 * (abs(x) / 66) ** 1.43) *
              (0.49 + 0.51 * soft(v * 1.7)) *
              (0.74 + 0.26 * max(0, front)) *
              (1 - 0.19 * q ** 8)
            crowns.push([x, y, z, light])
            if (j < rows) {
              const p = base + j * n + i,
                r = base + j * n + ((i + 1) % n)
              if (lower) faces.push(p, r, p + n, r, r + n, p + n)
              else faces.push(p, p + n, r, r, p + n, r + n)
            }
          }
        }
        // Seal both end rings.
        for (let j = 1; j < n - 1; j++) {
          const b = base + rows * n
          faces.push(base, base + j, base + j + 1, b, b + j + 1, b + j)
        }
        edge += w
      }
    }
    const teeth = add(
      skull,
      label + ' dental arch',
      faces,
      (o) => crowns.map(([x, y, z, l]) => [...shift(x, y, z, o), 0, 0, l]),
      channels,
      material({ color: 0xe5cfc3, roughness: 0.61, vertexColors: true }),
    )
    // The lip opening shields the incisors from the key light.
    const enamel = teeth.material
    controls.push((s) => {
      const light = (0.32 + 0.68 * soft(s.shape[0] * 2.65)) * (1 - 0.29 * s.shape[1])
      enamel.color.setHex(0xe5cfc3).multiplyScalar(light)
    })
    patch(
      skull,
      label + ' gingiva',
      96,
      10,
      (u, v, o) => {
        const x = 124 * (u - 0.5),
          scallop = 1.6 * cos((2 * PI * x) / 16)
        return [
          ...shift(
            x,
            (lower ? 591 : 562) + direction * (scallop - 12 * v),
            depth(x) - 3.5 + 1.5 * sin(v * PI),
            o,
          ),
          0,
          0,
          0.58 - 0.28 * abs(2 * u - 1),
        ]
      },
      channels,
      material({ color: 0x923f41, roughness: 0.64, vertexColors: true }),
    )
  }
  patch(
    skull,
    'Hard palate',
    40,
    20,
    (u, v) => {
      const q = 2 * u - 1
      return [247 + 54 * q, 558 + 9 * q * q - 9 * sin(PI * v), 82 + 47 * v - 21 * q * q, 0, 0, 0.32]
    },
    {},
    material({ color: 0x843737, vertexColors: true }),
  )
}

// Refine only the lip band after the original texture atlas has been baked.
// Adjacent triangles reuse identical edge indices, including the transition
// to the coarse cheek mesh. Retain original vertex IDs for the strand roots.
export function refineLips(mesh, coords) {
  const g = mesh.geometry,
    split = new Map(),
    pairs = [],
    triangles = []
  const border = (a, b) => {
    const key = Math.min(a, b) * coords.length + Math.max(a, b)
    if (!split.has(key)) {
      const [x, y] = coords[a],
        [u, v] = coords[b]
      if (abs((x + u) / 2 - 247) > 76 || abs((y + v) / 2 - 575) > 30) return -1
      split.set(key, coords.length + pairs.length)
      pairs.push([a, b])
    }
    return split.get(key)
  }
  const idx = g.index.array
  for (let i = 0; i < idx.length; i += 3) {
    const a = idx[i],
      b = idx[i + 1],
      c = idx[i + 2],
      p = border(a, b),
      q = border(b, c),
      r = border(c, a)
    if (p >= 0 && q >= 0 && r >= 0) {
      triangles.push(a, p, r, p, b, q, r, q, c, p, q, r)
      continue
    }
    let parts = [[a, b, c]]
    for (const [x, y, m] of [
      [a, b, p],
      [b, c, q],
      [c, a, r],
    ])
      if (m >= 0) {
        parts = parts.flatMap((t) => {
          if (!t.includes(x) || !t.includes(y)) return [t]
          const z = t.find((k) => k !== x && k !== y)
          return [
            [x, m, z],
            [m, y, z],
          ]
        })
      }
    for (const tri of parts) triangles.push(...tri)
  }
  const extend = (attr, depth = false) => {
    const size = attr.itemSize,
      arr = new Float32Array((coords.length + pairs.length) * size)
    arr.set(attr.array)
    pairs.forEach(([a, b], i) => {
      const k = (coords.length + i) * size
      for (let j = 0; j < size; j++) arr[k + j] = (arr[a * size + j] + arr[b * size + j]) / 2
      if (depth) {
        const x = (coords[a][0] + coords[b][0]) / 2 - 247,
          y = (coords[a][1] + coords[b][1]) / 2 - 571
        const ridge = curve(x, 51) * (curve(y + 8, 5) + curve(y - 12, 8))
        arr[k + 2] += (ridge * (0.32 + 0.09 * sin(x * 1.7))) / 244
      }
    })
    const out = new T.BufferAttribute(arr, size)
    out.name = attr.name
    return out
  }
  g.setIndex(triangles)
  for (const name of ['position', 'uv', 'color'])
    g.setAttribute(name, extend(g.attributes[name], name === 'position'))
  g.deleteAttribute('normal')
  g.computeVertexNormals()
  g.morphAttributes.position = g.morphAttributes.position.map((a) => extend(a, true))
  g.morphAttributes.normal = g.morphAttributes.position.map((a) => {
    const temp = new T.BufferGeometry()
    temp.setIndex(g.index)
    temp.setAttribute('position', a)
    temp.computeVertexNormals()
    temp.attributes.normal.name = a.name
    return temp.attributes.normal
  })
}
