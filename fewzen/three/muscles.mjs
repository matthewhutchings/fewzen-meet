import { T } from './graphics.mjs'

const clamp = (x) => Math.max(0, Math.min(1, x))
const bell = (x) => Math.exp(-x * x)
const jaw = (s) => s.hinge ?? s.shape[0]
const seal = (s) => s.shape[5] || 0
// Shortening and transverse expansion in portrait coordinates. The two
// paths in each pair follow the fitted landmarks on the two sides.
const bands = [
  ['zygomaticus', [117, 50, 205, 216, 57, 61], [346, 280, 425, 436, 287, 291], 15, 6, 5],
  ['buccinator', [187, 207, 212, 57], [411, 427, 432, 287], 19, 3, -7],
  ['masseter', [227, 137, 215, 172], [447, 366, 435, 397], 30, 3, 8],
  ['levatorLabii', [100, 36, 203, 165, 40], [329, 266, 423, 391, 304], 12, 4, 2.5],
  ['mentalis', [83, 201, 199], [313, 421, 199], 15, 5, 5],
  [
    'orbicularisOculi',
    [232, 230, 228, 226, 113, 52, 65, 55],
    [452, 450, 448, 446, 342, 282, 295, 285],
    12,
    0,
    3.6,
  ],
  [
    'orbicularisOris',
    [0, 37, 39, 40, 61, 91, 181, 84, 17],
    [0, 302, 269, 304, 291, 321, 405, 314, 17],
    9,
    0,
    3,
  ],
]
export const faceMuscles = {
  zygomaticus: (s) => clamp(0.56 * s.smile + 0.32 * (s.cheek ?? s.smile) + 0.28 * s.shape[2]),
  buccinator: (s) => clamp(0.64 * s.shape[1] + 0.43 * s.shape[2] + 0.19 * jaw(s)),
  masseter: (s) =>
    clamp(
      (1.1 * Math.max(0, jaw(s) - s.shape[0]) +
        0.48 * seal(s) +
        0.33 * s.shape[3] +
        0.36 * s.shape[2] +
        0.17 * s.smile) *
        (1 - jaw(s)),
    ),
  levatorLabii: (s) => clamp(0.58 * s.smile + 0.32 * s.shape[2] + 0.25 * s.shape[3] + 0.26 * jaw(s)),
  mentalis: (s) => clamp(0.68 * seal(s) + 0.57 * s.shape[1] + 0.28 * s.shape[3]),
  orbicularisOculi: (s) => clamp(0.46 * (s.cheek ?? s.smile) + 0.64 * Math.max(...s.lids)),
  orbicularisOris: (s) => clamp(0.8 * s.shape[1] + 0.63 * seal(s)),
}
// Find the nearest point and fractional arc length along a muscle fibre.
function influence(path, radius, p) {
  let best = Infinity,
    along = 0,
    length = 0
  for (let j = 1; j < path.length; j++) {
    const a = path[j - 1],
      d = path[j].clone().sub(a),
      l = d.length()
    const t = clamp(p.clone().sub(a).dot(d) / (l * l))
    const distance = p.distanceToSquared(d.multiplyScalar(t).add(a))
    if (distance < best) {
      best = distance
      along = length + t * l
    }
    length += l
  }
  const t = along / length
  return [Math.exp(-best / (radius * radius)), t]
}
export function muscleTargets(points, rest, boundary, edges) {
  const targets = {}
  for (const [name, left, right, width, pull, bulge] of bands) {
    const paths = [left, right].map((ids) => ids.map((i) => new T.Vector3(...points[i])))
    targets[name] = rest.map((xyz, i) => {
      // Shared rims must stay coincident with the separate eye, mouth
      // and cranium meshes even when several muscles contract together.
      if (
        boundary.has(i) ||
        (i >= points.length && edges[i - points.length].every((id) => boundary.has(id)))
      )
        return xyz
      const p = new T.Vector3(...xyz)
      const side = p.x < 252 ? -1 : 1,
        path = paths[side < 0 ? 0 : 1]
      const [w, t] = influence(path, width * 1.85, p)
      if (w < 0.001) return xyz
      const direction = path[0].clone().sub(path.at(-1)).normalize()
      const outward = new T.Vector3((p.x - 252) / 135, 0, 1).normalize()
      const middle = Math.sin(Math.PI * t)
      p.addScaledVector(direction, pull * w * t)
      p.addScaledVector(outward, bulge * w * (0.25 + 0.75 * middle))
      if (name === 'orbicularisOculi') p.y -= w * 3.8 * Math.tanh((p.y - 383) / 16)
      if (name === 'orbicularisOris') p.x -= w * side * Math.min(3, Math.abs(p.x - 247) * 0.045)
      return p.toArray()
    })
  }
  return targets
}

const scm = (s, side) => clamp(-side * s.yaw * 1.55 + side * s.roll * 3.5 + Math.max(0, s.pitch) * 3.6)
export const neckMuscles = {
  scmLeft: (s) => scm(s, -1),
  scmRight: (s) => scm(s, 1),
  platysma: (s) => clamp(0.65 * jaw(s) + 0.22 * s.shape[2] + 0.2 * s.shape[3]),
  suprahyoid: (s) => clamp(0.59 * jaw(s) + 0.3 * s.tongue.lift + 0.19 * s.tongue.dorsum),
}
const scmAngle = (y) => 1.52 - 0.0046 * (y - 500)
const sheetAngle = (y) => 0.72 + 0.0011 * (y - 610)
export function neckOffset(angle, y, o) {
  const a = Math.abs(angle),
    side = angle < 0 ? o.scmLeft : o.scmRight
  const ridge = (a - scmAngle(y)) / 0.175
  const tendon = (side || 0) * bell((y - 639) / 105)
  const sheet = (o.platysma || 0) * bell((a - sheetAngle(y)) / 0.29) * bell((y - 690) / 91)
  const throat = (o.suprahyoid || 0) * bell(a / 0.31) * bell((y - 720) / 60)
  return [
    tendon * (9 * bell(ridge) - 2.6 * bell(ridge + 1.6)) +
      sheet * 4.6 +
      throat * (6 * bell((y - 724) / 18) - 4 * bell((y - 747) / 18)),
    sheet * 4.3 - throat * 8.6,
  ]
}

// The inspection meshes sit just above the skin for visibility. Sample
// the animated attachments, including head rotation and overlapping poses.
export function muscleView(face, neck, heightAt, cols, rows) {
  const updates = []
  const groups = [face, neck].map((mesh) => {
    const g = new T.Group()
    g.name = 'Muscle inspection'
    mesh.parent.add(g)
    return g
  })
  const restColor = new T.Color(0xa4483c),
    activeColor = new T.Color(0xffb343)
  function bundle(mesh, name, ids, width) {
    const isFace = mesh === face
    const rings = 32,
      slices = 32
    const geometry = new T.BufferGeometry()
    const coords = new T.BufferAttribute(new Float32Array((rings + 1) * slices * 3), 3)
    coords.setUsage(T.DynamicDrawUsage)
    geometry.setAttribute('position', coords)
    const indices = [],
      colors = []
    for (let j = 0; j <= rings; j++) {
      for (let k = 0; k < slices; k++) {
        const a = j * slices + k,
          b = j * slices + ((k + 1) % slices)
        if (j < rings) indices.push(a, b, a + slices, b, b + slices, a + slices)
        const stria = 0.87 + 0.13 * Math.cos(2.67 * k + 0.34 * Math.sin(j * 0.22))
        const tip = 1 - Math.sin((Math.PI * j) / rings) ** 0.48
        colors.push(stria + 0.35 * tip, stria + 1.25 * tip, stria + 1.65 * tip)
      }
    }
    geometry.setAttribute('color', new T.Float32BufferAttribute(colors, 3))
    geometry.setIndex(indices)
    const mat = new T.MeshStandardMaterial({ vertexColors: true, roughness: 0.64, side: T.DoubleSide })
    const muscle = new T.Mesh(geometry, mat)
    muscle.frustumCulled = false
    muscle.name = name
    groups[isFace ? 0 : 1].add(muscle)
    const curve = new T.CatmullRomCurve3(ids.map(() => new T.Vector3()))
    const pos = new T.Vector3(),
      normal = new T.Vector3(),
      tangent = new T.Vector3(),
      lateral = new T.Vector3(),
      q = new T.Vector3()
    const index = mesh.morphTargetDictionary[name]
    updates.push(() => {
      const activation = clamp(mesh.morphTargetInfluences[index])
      mat.color.copy(restColor).lerp(activeColor, Math.sqrt(activation))
      ids.forEach((id, i) => mesh.getVertexPosition(id, curve.points[i]))
      for (let j = 0; j <= rings; j++) {
        const t = j / rings
        curve.getPoint(t, pos)
        curve.getTangent(t, tangent)
        if (isFace) normal.set(pos.x * 0.97, pos.y * 0.24, 1)
        else normal.set(pos.x * 1.6, 0, pos.z + 0.37)
        lateral.crossVectors(normal, tangent).normalize()
        normal.crossVectors(tangent, lateral).normalize()
        const belly = Math.sin(Math.PI * t) ** 0.62
        const r = (width * (0.14 + 0.86 * belly) * (1 + 0.18 * activation)) / 244
        pos.addScaledVector(normal, (3.6 + belly * (1.1 + activation * 2)) / 244)
        for (let k = 0; k < slices; k++) {
          const a = (2 * Math.PI * k) / slices
          q.copy(pos)
            .addScaledVector(lateral, r * Math.cos(a))
            .addScaledVector(normal, r * 0.44 * Math.sin(a))
          coords.setXYZ(j * slices + k, q.x, q.y, q.z)
        }
      }
      coords.needsUpdate = true
      geometry.computeVertexNormals()
    })
  }
  for (const [name, left, right, width] of bands) {
    bundle(face, name, left, width)
    bundle(face, name, right, width)
  }
  for (const [key, ids] of [
    ['browLeft', [67, 105]],
    ['browRight', [297, 334]],
    ['browInner', [109, 66]],
    ['browInner', [338, 296]],
    ['browKnit', [9, 107]],
    ['browKnit', [9, 336]],
  ]) {
    bundle(face, key, ids, key === 'browKnit' ? 10 : 22)
  }
  for (const side of [-1, 1]) {
    function trace(start, end, angle) {
      return Array.from({ length: 11 }, (_, i) => {
        const y = start + ((end - start) * i) / 10
        const a = angle(y)
        const col = Math.round(cols * (0.5 + (side * a) / (2 * Math.PI)))
        const h = heightAt(0.54, Math.abs((col / cols - 0.5) * 2 * Math.PI))
        const row = Math.round(0.54 * rows * clamp((y - 409) / (h - 409)))
        return row * (cols + 1) + col
      })
    }
    bundle(neck, side < 0 ? 'scmLeft' : 'scmRight', trace(493, 808, scmAngle), 17)
    bundle(neck, 'platysma', trace(582, 719, sheetAngle), 30)
    bundle(
      neck,
      'suprahyoid',
      trace(649, 752, (y) => 0.23 - (y - 649) * 0.0015),
      11,
    )
  }
  return {
    visible(on) {
      groups.forEach((g) => (g.visible = on))
    },
    update() {
      for (const fn of updates) fn()
    },
  }
}
