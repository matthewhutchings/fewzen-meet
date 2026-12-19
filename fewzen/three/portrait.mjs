import { handRig } from './hands.mjs'
import { dentalRig, refineLips } from './oral.mjs'
import { strandGroom } from './groom.mjs'
import { faceMuscles, muscleTargets, neckMuscles, neckOffset, muscleView } from './muscles.mjs'
import { detailedSkin } from './skin.mjs'
import { articulation } from './speech.mjs'
import { hair, backTone, rearPixel } from './hair.mjs'
// Portrait-specific registration in pixels. Coordinates are relative to the face crop.
import * as T from 'three'
const { min, max, cos, sin, PI, abs, exp } = Math
const clamp = (x) => min(1, max(0, x))
const ease = (x) => clamp(x) ** 2 * (3 - 2 * clamp(x))
const gauss = (x, w) => exp(-((x / w) ** 2))
const mix = (a, b, t) => a + (b - a) * t
const lerp = (a, b, t) => a.map((v, i) => mix(v, b[i], t))
const v3 = (x, y, z) => [(x - 254) / 244, (422 - y) / 244, z / 244]
const uv = (x, y) => [(x + 312) / 1122, 1 - (y + 180) / 1402]
export const shape = {
  jawOpen: (s) => s.shape[0],
  hinge: (s) => s.hinge ?? s.shape[0],
  roundOpen: (s) => s.shape[0] * s.shape[1],
  lipSeal: (s) => s.shape[5] || 0,
  mouthPucker: (s) => s.shape[1],
  mouthStretch: (s) => s.shape[2],
  mouthBite: (s) => s.shape[3],
  mouthSmile: (s) => s.smile,
  lipUpperLift: (s) =>
    clamp((0.23 * s.shape[0] + 0.29 * s.shape[2] + 0.62 * s.shape[3] + 0.1 * s.smile) * (1 - s.shape[5])),
  lipLowerDrop: (s) => s.shape[0] * (1 - s.shape[3]) * (1 - s.shape[5]),
  lipRollUpper: (s) => clamp(0.51 * s.shape[5] + 0.32 * s.shape[1]),
  lipRollLower: (s) => clamp(0.64 * s.shape[5] + 0.75 * s.shape[3]),
  jawForward: (s) => s.jawForward ?? clamp(0.4 * s.shape[1] + 0.22 * (s.hinge || 0)),
  jawSide: (s) => s.jawSide ?? 0.24 * (s.hinge || 0) * (s.motion?.side ?? 0),
  cornerLeft: (s) => clamp(0.28 * s.shape[2] + 0.25 * s.smile + 0.16 * (s.motion?.side ?? 0)),
  cornerRight: (s) => clamp(0.23 * s.shape[2] + 0.32 * s.smile - 0.16 * (s.motion?.side ?? 0)),
}
const upper = [78, 191, 80, 81, 82, 13, 312, 311, 310, 415, 308]
const lower = [78, 95, 88, 178, 87, 14, 317, 402, 318, 324, 308]
const eyes = [
  [
    [33, 246, 161, 160, 159, 158, 157, 173, 133],
    [33, 7, 163, 144, 145, 153, 154, 155, 133],
  ],
  [
    [362, 398, 384, 385, 386, 387, 388, 466, 263],
    [362, 382, 381, 380, 374, 373, 390, 249, 263],
  ],
]
function line(arr, t) {
  const n = clamp(t) * (arr.length - 1),
    k = min(arr.length - 2, Math.floor(n))
  return lerp(arr[k], arr[k + 1], n - k)
}
function group(parent, name, x = 0, y = 0, z = 0) {
  const g = new T.Group()
  g.name = name
  g.position.set(x, y, z)
  parent.add(g)
  return g
}
function grid(w, h, wrap = false) {
  const indices = []
  for (let j = 0; j < h; j++)
    for (let i = 0; i < w; i++) {
      const a = j * (wrap ? w : w + 1) + i,
        b = wrap && i === w - 1 ? a - w + 1 : a + 1,
        c = a + (wrap ? w : w + 1),
        d = b + (wrap ? w : w + 1)
      indices.push(a, b, d, a, d, c)
    }
  return indices
}
// Close quickly, settle on the lower lid, then release more slowly.
// Stagger the two sides by a few milliseconds without losing contact.
const beats = [
  [1.9, 0.095, 0.038, 0.156],
  [5.16, 0.081, 0.046, 0.183],
  [8.93, 0.105, 0.031, 0.154],
  [10.98, 0.09, 0.049, 0.19],
  [15.22, 0.087, 0.036, 0.158],
]
export function blinkAt(t, side) {
  const phase = t % 16.4,
    cycle = Math.floor(t / 16.4)
  for (const [n, [at, down, hold, up]] of beats.entries()) {
    const d = phase - at + 0.41 * sin(cycle * (n + 1) * 2.61) + (side === n % 2 ? 0.003 : -0.003)
    if (d < -down || d > up + hold) continue
    return ease((d + down) / down) * (1 - ease((d - hold) / up))
  }
  return 0
}
export async function portrait() {
  const [data, map, left, right, speech, details] = await Promise.all([
    fetch('/mesh.json').then((r) => r.json()),
    ...[4, 5, 1, 2].map((i) => new T.TextureLoader().loadAsync('/view' + i + '.png')),
    fetch('/details')
      .then((r) => r.json())
      .then(async (files) =>
        Object.fromEntries(
          await Promise.all(
            Object.entries(files).map(async ([key, url]) => {
              const img = await new T.ImageLoader().loadAsync(url)
              const canvas = document.createElement('canvas')
              canvas.width = img.width
              canvas.height = img.height
              const ctx = canvas.getContext('2d')
              ctx.drawImage(img, 0, 0)
              return [key, ctx.getImageData(0, 0, img.width, img.height)]
            }),
          ),
        ),
      ),
  ])
  for (const tex of [left, right, speech]) {
    tex.colorSpace = T.SRGBColorSpace
    tex.anisotropy = 8
  }
  map.colorSpace = T.SRGBColorSpace
  map.anisotropy = 8
  const raw = data.rim
  data.rim = raw.map((p, i) =>
    p.map((x, k) => {
      if (k === 2 || p[1] > 350) return x
      let v = 0
      for (let n = -5; n <= 5; n++) v += raw[(i + n + 432) % 432][k] / 11
      const shell = mix(x, v, 0.84)
      const inset = ease((391 - p[1]) / 122)
      return k === 0 ? mix(shell, 254, 0.118 * inset) : shell + 42 * ease((200 - p[1]) / 134)
    }),
  )
  const points = data.points
  const { oval } = data
  const root = new T.Group()
  root.name = 'Matthew | Business'
  const body = group(root, 'Torso'),
    pivot = group(body, 'HeadPivot', 0, -0.59, -0.08),
    skull = group(pivot, 'Cranium', 0, 0.59, 0.08)
  const controls = [],
    meshes = []
  function material(config = {}) {
    return new T.MeshStandardMaterial({ roughness: 0.88, metalness: 0, side: T.DoubleSide, ...config })
  }
  const skin = material({ map, vertexColors: true })
  const insideMouth = material({ map: speech, vertexColors: true })
  function add(parent, name, faces, vertices, channels = {}, mat = skin) {
    const geo = new T.BufferGeometry(),
      rest = vertices({})
    geo.setIndex(faces)
    const attr = (pts) =>
      new T.Float32BufferAttribute(
        pts.flatMap((p) => v3(...p)),
        3,
      )
    geo.setAttribute('position', attr(rest))
    geo.setAttribute(
      'uv',
      new T.Float32BufferAttribute(
        rest.flatMap((p) => uv(p[3] ?? p[0], p[4] ?? p[1])),
        2,
      ),
    )
    geo.setAttribute(
      'color',
      new T.Float32BufferAttribute(
        rest.flatMap((p) => Array(3).fill(p[5] ?? 1)),
        3,
      ),
    )
    geo.computeVertexNormals()
    if (Object.keys(channels).length) {
      geo.morphAttributes.position = []
      geo.morphAttributes.normal = []
      for (const key of Object.keys(channels)) {
        const temp = new T.BufferGeometry()
        temp.setIndex(faces)
        temp.setAttribute('position', attr(vertices({ [key]: 1 })))
        temp.computeVertexNormals()
        for (const a of ['position', 'normal']) {
          temp.attributes[a].name = key
          geo.morphAttributes[a].push(temp.attributes[a])
        }
      }
    }
    const m = new T.Mesh(geo, mat)
    m.name = name
    parent.add(m)
    meshes.push(m)
    if (m.morphTargetInfluences)
      controls.push((s) => Object.values(channels).forEach((fn, i) => (m.morphTargetInfluences[i] = fn(s))))
    return m
  }
  function patch(parent, name, w, h, fn, channels = {}, mat = skin, wrap = false) {
    return add(
      parent,
      name,
      grid(w, h, wrap),
      (o) => {
        const pts = []
        for (let j = 0; j <= h; j++)
          for (let i = 0; i < (wrap ? w : w + 1); i++) pts.push(fn(i / w, j / h, o))
        return pts
      },
      channels,
      mat,
    )
  }
  // Boundaries are shared with the lip, eye and skull surfaces.
  function landmark(i, o) {
    const {
      jawOpen: j = 0,
      roundOpen: roundGap = 0,
      hinge: jaw = 0,
      lipSeal: seal = 0,
      mouthPucker: r = 0,
      mouthStretch: e = 0,
      mouthBite: b = 0,
      mouthSmile: m = 0,
      browInner = 0,
      browLeft = 0,
      browRight = 0,
      browKnit = 0,
    } = o
    let [x, y, z] = points[i]
    const q = (x - 247) / 69
    const top = upper.includes(i),
      bottom = lower.includes(i) && !top
    const inside = top || bottom
    const affect = ease((y - 474) / 85)
    const near = inside ? 1 : gauss(q, 1.37) * gauss(y - 571, 49)
    const lip = inside ? 1 : ease((y - 508) / 44) * ease((640 - y) / 48) * ease((122 - abs(x - 247)) / 54)
    const low = inside ? +bottom : ease((y - 565) / 17)
    // Apply the mandibular arc about the condyles. Blend to the measured
    // speaking displacement near the lip, where soft tissue moves separately.
    const mandible = ease((y - 509) / 96) * ease((z + 54) / 92)
    const angle = 0.148 * jaw * mandible
    const dy = (z + 47) * sin(angle) + (y - 458) * (cos(angle) - 1)
    const dz = (z + 47) * (cos(angle) - 1) - (y - 458) * sin(angle)
    const lift = gauss(q, 0.86)
    x +=
      q * lip * (-19 * r + 10 * e) + affect * (0.53 * m * data.smile[i][0] + 0.23 * j * data.speaking[i][0])
    y +=
      mix(dy, 0.62 * j * data.speaking[i][1], lip) +
      lip *
        (r * (5 + 2 * q * q - 1.5 * low) - e * (1 - low) * 3 - b * low * 5 + seal * (1 - 2 * low) * 1.4) *
        lift
    y += m * affect * mix(0.53 * data.smile[i][1], -2 - 9 * clamp(q * q), lip)
    z += dz * (1 - 0.77 * lip) + near * (20 * r - 4 * e - 9 * b * low + 2 * m + 3 * seal)
    if (inside) {
      const ix = bottom ? lower.indexOf(i) : upper.indexOf(i)
      const a = points[upper[ix]],
        l = points[lower[ix]]
      const arc = sin((PI * ix) / 10)
      // Both lip margins converge on exactly the same seam during a seal.
      const opening =
        arc ** 0.83 * (0.14 * (1 - seal) + 44 * j + 6 * roundGap - 3 * b - 29 * roundGap * (1 - arc ** 2))
      x += q * r * (1 - 2 * q * q)
      const margin =
        (a[1] + l[1]) / 2 + 11 * j * (1 - arc) - m * (1 + 6 * q * q) + r * (5 + 1.5 * q * q) - 3 * e * arc
      y = margin - 6.1 * j * arc - 1.6 * roundGap * arc + (bottom ? opening : 0)
      z =
        mix(a[2], l[2], 0.5) +
        r * (20 - 5 * q * q) -
        4 * e +
        2 * m +
        3 * seal -
        (bottom ? 6 * j + 9 * b : 0)
    }
    // Keep the pressure seam shared. Roll the outer tissue over it on
    // contact and retract only the lower margin against the incisors for F/V.
    const center = gauss(q, 0.84),
      rim = inside ? 1 : gauss(points[i][1] - 571, 21) * lip
    const roll = (1 - low) * (o.lipRollUpper || 0) + low * (o.lipRollLower || 0)
    const liftLip = (1 - low) * (o.lipUpperLift || 0)
    const drop = low * (o.lipLowerDrop || 0)
    const corner = (q < 0 ? o.cornerLeft : o.cornerRight) || 0
    y += rim * center * (3.2 * drop - 4 * liftLip + (inside ? 0 : (1 - 2 * low) * 2 * roll))
    y -= corner * gauss(abs(q) - 0.94, 0.35) * lip * 3.3
    z += rim * center * ((inside ? -2.6 : 2.1) * roll + 2.2 * drop + 1.4 * liftLip)
    const travel = inside ? 0 : mandible * (1 - lip)
    z += 4 * travel * (o.jawForward || 0)
    x += 3.2 * travel * (o.jawSide || 0)
    // Move the forehead and brow ridge while keeping the orbital margins
    // fixed. The cornea and lids use those same landmarks.
    if (y < 378 && !eyeBoundary.has(i) && !oval.includes(i)) {
      const d = abs(x - 254),
        side = x < 254 ? -1 : 1
      const band = gauss(y - (side < 0 ? 335 : 342), 44) * ease((378 - y) / 28)
      const inner = gauss(d - 48, 42) * band
      const outer = gauss(d - 104, 49) * band
      const arch = side < 0 ? browLeft : browRight
      const localInner = side < 0 ? o.innerLeft : o.innerRight
      y -= inner * 11 * (localInner || 0)
      y -= inner * (13 * browInner - 8 * browKnit) + outer * 15 * arch
      x += side * (outer * 1.9 * arch - inner * 4 * browKnit)
      z += inner * (2 * browKnit - 1.4 * browInner) - outer * arch
    }
    // Lift the cheek pads with the corners of the mouth.
    const cheek = gauss(abs(x - 251) - 95, 54) * gauss(y - 459, 58)
    y -= m * 4 * cheek
    z += m * 2 * cheek
    // Local actions taper to zero on the shared eye, cranium and oral rims.
    if (!inside && !eyeBoundary.has(i) && !oval.includes(i)) {
      const side = x < 251 ? -1 : 1
      const lift = side < 0 ? o.padLeft : o.padRight
      const dimple = side < 0 ? o.dimpleLeft : o.dimpleRight
      const curl = (dimple || 0) * gauss(abs(x - 247) - 84, 20) * gauss(y - 570, 26)
      const nostril = (o.noseFlare || 0) * gauss(abs(x - 249) - 34, 15) * gauss(y - 501, 14)
      const chin = (o.chinRaise || 0) * gauss(x - 247, 46) * gauss(y - 622, 25)
      y -= 6 * cheek * (lift || 0) + 3 * curl + 4 * chin + 1.5 * nostril
      x += side * (3 * curl + 2.2 * nostril)
      z += 4 * cheek * (lift || 0) - 4 * curl + 3 * chin + nostril
    }
    return [x, y, z]
  }
  const eyeBoundary = new Set(eyes.flat(2))
  const faceChannels = {
    ...shape,
    ...faceMuscles,
    innerLeft: (s) => clamp((s.motion?.inner ?? 0) + 0.38 * (s.motion?.side ?? 0)),
    innerRight: (s) => clamp((s.motion?.inner ?? 0) - 0.38 * (s.motion?.side ?? 0)),
    padLeft: (s) => clamp((s.motion?.dimple ?? 0) * 1.1 + 0.12 * (s.motion?.side ?? 0)),
    padRight: (s) => clamp((s.motion?.dimple ?? 0) * 0.86 - 0.12 * (s.motion?.side ?? 0)),
    dimpleLeft: (s) => clamp((s.motion?.dimple ?? 0) * (1.15 + s.tilt * 0.48)),
    dimpleRight: (s) => clamp((s.motion?.dimple ?? 0) * (0.89 - s.tilt * 0.48)),
    noseFlare: (s) => s.motion?.flare ?? 0,
    chinRaise: (s) => (s.motion?.tension ?? 0) * (1 - s.shape[0]),
    browInner: (s) => clamp(0.72 * s.lift + 0.4 * s.question + 0.18 * s.think + 0.24 * s.cheek),
    browLeft: (s) =>
      clamp(0.67 * s.lift + 0.29 * s.tilt + 0.43 * s.think + 0.32 * s.question + 0.11 * s.smile),
    browRight: (s) =>
      clamp(0.67 * s.lift - 0.29 * s.tilt + 0.12 * s.think + 0.52 * s.question + 0.13 * s.smile),
    browKnit: (s) =>
      clamp(0.26 * s.think * (1 - s.question) * (1 - s.lift) + 0.08 * s.look + (s.motion?.knit ?? 0)),
  }
  // Refine the facial triangles while preserving the tracked boundaries.
  const original = data.faces.flat()
  const edgeMap = new Map(),
    edges = [],
    indices = []
  function midpoint(a, b) {
    const key = min(a, b) * 468 + max(a, b)
    if (!edgeMap.has(key)) {
      edgeMap.set(key, 468 + edges.length)
      edges.push([a, b])
    }
    return edgeMap.get(key)
  }
  for (let i = 0; i < original.length; i += 3) {
    const [a, b, c] = original.slice(i, i + 3),
      p = midpoint(a, b),
      q = midpoint(b, c),
      r = midpoint(c, a)
    indices.push(a, p, r, p, b, q, q, c, r, p, q, r)
  }
  const adj = points.map(() => new Set())
  for (const [a, b] of edges) {
    adj[a].add(b)
    adj[b].add(a)
  }
  const boundary = new Set([...upper, ...lower, ...oval, ...eyes.flat(2)])
  let contractions
  const facialMesh = add(
    skull,
    'Facial surface',
    indices,
    (o) => {
      const key = Object.keys(o)[0]
      if (contractions?.[key]) return contractions[key]
      const pts = points.map((_, i) => landmark(i, o))
      const filtered = pts.map(([x, y, z], i) => [
        x,
        y,
        boundary.has(i)
          ? z
          : mix(z, [...adj[i]].reduce((sum, j) => sum + pts[j][2], 0) / adj[i].size, 0.22),
      ])
      // Estimate curvature from both triangles sharing each interior edge.
      const refined = [
        ...filtered,
        ...edges.map(([a, b]) => {
          const p = lerp(filtered[a], filtered[b], 0.5)
          const opposite = [...adj[a]].filter((i) => adj[b].has(i))
          if (opposite.length === 2 && !(boundary.has(a) && boundary.has(b))) {
            const [c, d] = opposite.map((i) => filtered[i])
            for (let k = 0; k < 3; k++) p[k] += 0.105 * (c[k] + d[k] - 2 * p[k])
          }
          return p
        }),
      ]
      if (!key) contractions = muscleTargets(points, refined, boundary, edges)
      return refined
    },
    faceChannels,
  )
  const front = pixels(map)
  const faceReference =
    data.macro?.length === points.length && details.skin?.width === 1122 && details.skin.height === 1402
      ? details.skin
      : null
  // Keep the gaze rig. Project the macro eye openings onto the original
  // curved corneas, with a separate chart so the lashes stay on the lids.
  let iris = skin
  if (faceReference) {
    const strip = document.createElement('canvas')
    strip.width = 760
    strip.height = 140
    strip.getContext('2d').putImageData(faceReference, -190, -475)
    const color = new T.CanvasTexture(strip)
    color.colorSpace = T.SRGBColorSpace
    color.anisotropy = 8
    iris = material({ map: color, roughness: 0.65 })
  }
  for (const [i, [a, b]] of eyes.entries()) {
    const arc = (ids, u, o) =>
      line(
        ids.map((id) => landmark(id, o)),
        u,
      )
    const surface = (u, v, o) => {
      const p = lerp(arc(a, u, o), arc(b, u, o), v)
      p[2] += 3.6 * 4 * v * (1 - v) * sin(PI * u)
      return p
    }
    const cornea = patch(
      skull,
      'Cornea ' + i,
      40,
      16,
      (u, v, o) => {
        const p = surface(u, v, o)
        const weight = sin(PI * u) * sin(PI * v) ** 0.35
        p[0] += (o.gazeX || 0) * weight * 3.2
        p[1] += (o.gazeY || 0) * weight * 1.7
        return p
      },
      { mouthSmile: shape.mouthSmile, gazeX: (s) => s.gazeX, gazeY: (s) => s.gazeY },
      iris,
    )
    if (iris !== skin) {
      const upper = a.map((k) => data.macro[k]),
        lower = b.map((k) => data.macro[k])
      for (let j = 0; j <= 16; j++)
        for (let k = 0; k <= 40; k++) {
          const u = k / 40,
            v = j / 16
          const [x, y] = lerp(line(upper, u), line(lower, u), v)
          cornea.geometry.attributes.uv.setXY(41 * j + k, (x - 190) / 760, 1 - (y - 475) / 140)
        }
    }
    // Use a common horizontal coordinate on both margins. The tracked
    // upper and lower points have different spacing, especially near the nose.
    const left = points[a[0]][0],
      right = points[a.at(-1)][0]
    function atX(ids, x, o) {
      let k = 1
      while (k < ids.length - 1 && points[ids[k]][0] < x) k++
      const l = ids[k - 1],
        r = ids[k]
      return lerp(landmark(l, o), landmark(r, o), clamp((x - points[l][0]) / (points[r][0] - points[l][0])))
    }
    // Trace the upper lash roots on the macro reference. The lower lid
    // keeps its own skin map so photographed lashes never move with it.
    const macro = details.lids?.width === 2172 && details.lids.height === 724 ? details.lids : null
    const roots =
      i === 0
        ? [344, 357, 364, 388, 402, 409, 413, 414, 412, 404, 391, 377, 363, 353, 349, 348, 341]
        : [364, 369, 373, 381, 391, 404, 417, 430, 440, 445, 446, 445, 441, 436, 425, 415, 410]
    const rootPoints = roots.map((y) => [y])
    const rootY = (u) => line(rootPoints, u)[0]
    const fold = (u) =>
      macro
        ? 1 -
          (rootY(u) -
            (i === 0
              ? line([[326], [323], [313], [290], [315]], u)[0]
              : line([[320], [321], [344], [363], [365]], u)[0])) /
            218
        : 0.27 + 0.46 * (1 - sin(PI * u)) + 0.017 * sin(14 * u + i)
    function upperSkin(chart) {
      chart.width = 736
      chart.height = 218
      const ctx = chart.getContext('2d')
      const img = ctx.createImageData(chart.width, chart.height)
      for (let col = 0; col < chart.width; col++) {
        const u = col / (chart.width - 1),
          arch = sin(PI * u)
        const x = Math.round((i === 0 ? 130 : 1350) + u * 735)
        const edge = rootY(u)
        for (let row = 0; row < chart.height; row++) {
          const v = row / (chart.height - 1)
          const y = Math.round(edge - 5 - (1 - v) * 218)
          const q = 4 * (row * chart.width + col),
            p = 4 * (y * macro.width + x)
          const stride = 4 * macro.width
          // Preserve small folds when the atlas is minified to a few dozen
          // screen pixels. Keep the independently modelled lash base dark.
          const relief =
            macro.data[p + 1] -
            0.25 *
              (macro.data[p + 1 - 16] +
                macro.data[p + 1 + 16] +
                macro.data[p + 1 - 4 * stride] +
                macro.data[p + 1 + 4 * stride])
          for (let c = 0; c < 3; c++) {
            const base = macro.data[p + c] * (i === 0 ? 1.02 : 0.91) + [0, 6, 3][c]
            img.data[q + c] =
              (base + clamp((relief + 24) / 48) * 17 - 8.5) * (1 - 0.6 * ease((v - 0.951) / 0.045))
          }
          img.data[q + 3] = 255 * ease(v / 0.43) * ease(arch / 0.68)
        }
      }
      ctx.putImageData(img, 0, 0)
    }
    for (const top of [true, false]) {
      // Calibrated socket tones, from temporal to nasal. Sample fine skin
      // relief below each eye, avoiding the lashes and iris in the portrait.
      const chart = document.createElement('canvas')
      if (top && macro) upperSkin(chart)
      else {
        chart.width = 385
        chart.height = 161
        const ctx = chart.getContext('2d'),
          image = ctx.createImageData(chart.width, chart.height)
        const palette =
          i === 0
            ? [
                [135, 90, 67],
                [153, 103, 80],
                [154, 102, 79],
                [120, 74, 55],
                [77, 40, 30],
              ]
            : [
                [197, 139, 101],
                [206, 141, 113],
                [215, 151, 120],
                [188, 116, 87],
                [120, 59, 41],
              ]
        const skinValue = (x, y) => front[4 * (1122 * y + x) + 1]
        for (let col = 0; col < chart.width; col++) {
          const u = col / (chart.width - 1),
            arch = sin(PI * u),
            tone = line(palette, i === 0 ? u : 1 - u)
          const x = (i === 0 ? 426 : 604) + Math.floor(108 * u)
          for (let row = 0; row < chart.height; row++) {
            const v = row / (chart.height - 1),
              q = 4 * (row * chart.width + col)
            const y = (i === 0 ? 591 : 600) + Math.floor(48 * v + 4 * arch)
            const detail =
              skinValue(x, y) -
              0.25 * (skinValue(x - 2, y) + skinValue(x + 2, y) + skinValue(x, y - 2) + skinValue(x, y + 2))
            const crease = v - fold(u)
            const shade = top
              ? 0.86 +
                0.14 * gauss(v - 0.61, 0.24) -
                0.13 * arch * gauss(crease, 0.037) -
                0.08 * gauss(crease, 0.09) -
                0.12 * gauss(v - 0.9, 0.055) -
                0.45 * ease((v - 0.928) / 0.065)
              : 0.93 + 0.11 * gauss(v - 0.78, 0.11) - 0.34 * ease((v - 0.84) / 0.16)
            for (let c = 0; c < 3; c++)
              image.data[q + c] = tone[c] * shade + Math.max(-10, min(10, detail)) * 0.55
            image.data[q + 3] = 255 * ease(v / (top ? 0.24 : 0.64)) * ease(arch / (top ? 0.48 : 0.75))
          }
        }
        ctx.putImageData(image, 0, 0)
      }
      const tex = new T.CanvasTexture(chart)
      tex.colorSpace = T.SRGBColorSpace
      tex.anisotropy = 8
      const lidMat = material({
        map: tex,
        transparent: true,
        depthWrite: false,
        roughness: 1,
        vertexColors: true,
      })
      const travel = (s) => {
        const closure = s.lids[i]
        const squint = top ? 0.05 * s.smile + 0.14 * max(0, s.gazeY) : 0.18 * s.cheek
        const focus = s.motion ? 0.105 - 0.105 * (s.motion.widen ?? 0) : 0
        const rest = focus * (top ? 1 : 0.4) + squint +
          (s.motion?.squint ?? 0) * (top ? 0.38 : 0.62) * (i ? 0.94 : 1.06)
        return closure + (1 - closure) * clamp(rest)
      }
      const lidPoint = (u, v, o) => {
        const x = mix(left, right, u)
        const high = atX(a, x, o),
          low = atX(b, x, o)
        const arch = sin(PI * u),
          span = low[1] - high[1]
        const shut = o.blink || 0
        const closed = mix(points[a[0]][1], points[a.at(-1)][1], u) + arch * (i === 0 ? 4.7 : 5.5)
        const target = closed + (top ? 0.75 : -0.75) * (0.4 + 0.6 * arch)
        const base = top ? high : low
        const edge = mix(base[1], target, shut)
        const anchor = mix(base[1] + (top ? -0.72 : 0.86) * arch, closed + (top ? -35 : 14), shut)
        const py = mix(anchor, edge, v)
        const depth = clamp((py - high[1]) / max(0.1, span))
        const z =
          mix(high[2], low[2], depth) +
          arch * (0.85 + 4 * depth * (1 - depth) * 3.7 + 2.4 * (o.sweep || 0) * v) +
          shut *
            arch *
            (top
              ? 1.1 * gauss(v - 0.62, 0.26) -
                0.38 * gauss(v - fold(u), 0.065) +
                0.51 * gauss(v - 0.94, 0.055)
              : 0.47 * gauss(v - 0.73, 0.14)) +
          (top ? 12 * shut * (1 - ease(v / 0.65)) + 4 * (o.sweep || 0) * (1 - v) : 0) +
          shut * ((top ? 5 : 3.9) + 2.8 * (1 - arch))
        return [base[0] + shut * (2 * u - 1) * 12, py, z]
      }
      const channels = {
        blink: travel,
        sweep: (s) => 4 * travel(s) * (1 - travel(s)),
        mouthSmile: shape.mouthSmile,
      }
      const lid = patch(skull, (top ? 'Upper lid ' : 'Lower lid ') + i, 96, 48, lidPoint, channels, lidMat)
      for (let j = 0; j <= 48; j++)
        for (let k = 0; k <= 96; k++) {
          const index = 97 * j + k
          lid.geometry.attributes.uv.setXY(index, k / 96, 1 - j / 48)
          // The lash shadow survives minification when the open lid is
          // compressed into just one or two pixels.
          const shade = 1 - (top ? 0.68 : 0.37) * ease((j - 43) / 5)
          lid.geometry.attributes.color.setXYZ(index, shade, shade, shade)
        }
      lid.renderOrder = top ? 5 : 4
      if (top) {
        // Tapered, curved lash ribbons rooted on the moving margin. Share
        // both the closure and intermediate sweep targets with the lid.
        const count = 78,
          steps = 5
        const triangles = Array.from({ length: count }, (_, n) =>
          grid(1, steps).map((k) => k + n * 2 * (steps + 1)),
        ).flat()
        const lashes = add(
          skull,
          'Lash fringe ' + i,
          triangles,
          (o) => {
            const pts = []
            for (let n = 0; n < count; n++) {
              const u = 0.065 + (0.87 * (n + 0.26 * sin(n * 3.57))) / count
              const p = lidPoint(u, 1, o),
                outer = i === 0 ? 1 - u : u
              const len =
                (5.75 + 2.15 * sin(17.4 * n) + 0.96 * cos(5.76 * n)) *
                ease(outer / 0.32) *
                (0.55 + 0.56 * sin(PI * u))
              const drift = (i === 0 ? -1 : 1) * (0.04 + 0.5 * outer) + 0.29 * sin(11 * n)
              for (let k = 0; k <= steps; k++) {
                const t = k / steps,
                  w = (0.21 + 0.075 * sin(n * 43)) * (1 - 0.94 * t)
                const x = p[0] + drift * len * t + 0.52 * sin(9 * n) * sin(PI * t)
                const y = p[1] - 0.45 + len * t * (0.36 + 1.06 * (o.blink || 0) - 0.59 * t)
                const z = p[2] + 0.32 + len * t * (1 - 0.38 * (o.blink || 0))
                pts.push([x - w, y, z], [x + w, y, z])
              }
            }
            return pts
          },
          channels,
          new T.MeshBasicMaterial({
            color: 0x321b13,
            side: T.DoubleSide,
            transparent: true,
            depthWrite: false,
            opacity: 0.74,
          }),
        )
        lashes.renderOrder = 6
      }
    }
  }
  function mouth(u, o) {
    const t = line(
        upper.map((i) => landmark(i, o)),
        u,
      ),
      b = line(
        lower.map((i) => landmark(i, o)),
        u,
      )
    return [t, b]
  }
  // Continuous inner lip walls lead to a dark oral cavity. The dental
  // arch and tongue sit in front of its back wall, occluded by the lips.
  const cavity = material({ color: 0x40171c, vertexColors: true })
  patch(
    skull,
    'Oral cavity',
    80,
    32,
    (u, v, o) => {
      const [top, bottom] = mouth(u, o)
      const p = lerp(top, bottom, v)
      const inset = ease(min(v, 1 - v) * 7) * ease(min(u, 1 - u) * 9)
      p[2] = mix(p[2], 65 + 8 * cos(2 * PI * u), inset)
      return [...p, 0, 0, 1 - 0.78 * inset]
    },
    shape,
    cavity,
  )
  dentalRig({ skull, add, patch, material, controls, hinge: shape.hinge })
  // Rounded cross sections run from the tongue root to the tip. The pulp
  // rolls underneath the blade and the midline groove fades near the apex.
  const tongueMat = insideMouth.clone()
  tongueMat.roughness = 0.59
  patch(
    skull,
    'Tongue',
    88,
    58,
    (u, v, o) => {
      const theta = 2 * PI * u
      const q = sin(theta),
        dorsal = cos(theta)
      const tip = ease((v - 0.25) / 0.75),
        blade = ease((v - 0.37) / 0.55)
      const taper = Math.sqrt(max(0, 1 - clamp((v - 0.74) / 0.26) ** 2))
      const cap = Math.sqrt(max(0, 1 - clamp((v - 0.78) / 0.22) ** 2))
      const width =
        (44 - 11 * tip - 8 * (o.tongueUp || 0) * blade - 6 * (o.tongueForward || 0) * blade) * cap
      const groove = gauss(q, 0.115) * max(0, dorsal) * sin(PI * v)
      const x = 247 + width * q + 1.1 * sin(PI * v)
      const thickness = (12 - 6 * tip) * taper
      const y =
        585.5 +
        3 * v +
        2 * gauss(v, 0.15) -
        3.5 * gauss(v - 0.38, 0.28) -
        thickness * dorsal +
        1.4 * groove +
        0.23 * sin(29 * theta) * sin(78 * v) * cap * max(0, dorsal) +
        (o.hinge || 0) * (8 + 6 * v) -
        (o.tongueUp || 0) * blade * 16.2 -
        (o.tongueForward || 0) * blade * 3.2 -
        (o.tongueDorsum || 0) * gauss(v - 0.43, 0.26) * 10 +
        (o.tongueGroove || 0) * groove * 4
      const z =
        74 +
        49 * v -
        7 * q * q * cap -
        (o.hinge || 0) * 5 * v +
        (o.tongueUp || 0) * 6 * blade +
        (o.tongueForward || 0) * 24 * blade -
        (o.tongueDorsum || 0) * 5 * v
      const light =
        (0.135 + 0.63 * ease((v - 0.24) / 0.66)) *
        (0.24 + 0.76 * ease((dorsal + 0.1) / 1.1)) *
        (1 - 0.25 * groove)
      return [x, y, z, 252 + q * 50 * cap, 573 + 34 * v + q * q * 3, light]
    },
    {
      hinge: (s) => shape.hinge(s) * (1 - s.tongue.forward),
      tongueUp: (s) => s.tongue.lift,
      tongueForward: (s) => s.tongue.forward,
      tongueDorsum: (s) => s.tongue.dorsum,
      tongueGroove: (s) => s.tongue.groove,
    },
    tongueMat,
    true,
  )
  // Sections of the temporal bone and hair volume, continuing around the back of the skull.
  const rimChannels = {
    jawOpen: shape.jawOpen,
    hinge: shape.hinge,
    mouthPucker: shape.mouthPucker,
    mouthStretch: shape.mouthStretch,
    mouthSmile: shape.mouthSmile,
  }
  function segment(u) {
    const k = u * 36
    return [Math.floor(k) % 36, (Math.floor(k) + 1) % 36, k % 1]
  }
  function outer(u, o) {
    const [i, j, f] = segment(u)
    const pt = data.rim[Math.round(u * 432) % 432].slice()
    const a = lerp(points[oval[i]], points[oval[j]], f),
      b = lerp(landmark(oval[i], o), landmark(oval[j], o), f)
    return pt.map((v, k) => v + b[k] - a[k])
  }
  const scalp = patch(
    skull,
    'Temples and scalp',
    432,
    26,
    (u, v, o) => {
      const [i, j, f] = segment(u)
      const a = lerp(landmark(oval[i], o), landmark(oval[j], o), f),
        b = outer(u, o)
      const hair = ease((380 - b[1]) / 192)
      const p = lerp(a, b, sin((v * PI) / 2))
      p[2] = mix(a[2], b[2], 1 - cos((v * PI) / 2)) + hair * 17 * sin(v * PI) * ease(v * 3)
      return p
    },
    rimChannels,
    skin.clone(),
    false,
  )
  // Bake the three camera projections into one UV chart for the cranial surface.
  function project(x, y, z, side) {
    const sx =
      side === 1 ? 0.815 * x - 0.106 * y - 0.788 * z + 69.627 : 0.791 * x + 0.162 * y + 0.765 * z + 14.615
    const dx = side === 1 ? sx : 510 - sx
    const ty = max(82, y + 6)
    const limit =
      ty < 375
        ? min(479, 383 + (ty - 59) * 0.82, 449 + (375 - ty) * 0.29)
        : max(346, 450 - (ty - 375) * 0.5)
    let h = dx > limit ? limit - (dx - limit) * 0.44 : dx
    // Register the preauricular area on the cheek side of the helix.
    const temple = ease((ty - 286) / 108)
    const cheek = dx - 13 - 18 * ease((ty - 478) / 112)
    const mapped = cheek < 322 ? cheek : 322 + (cheek - 322) * 0.58
    const wrap = mapped < 335 ? mapped : 335 + 24 * Math.tanh((mapped - 335) / 24)
    h = mix(h, wrap, temple)
    const back = ease((dx - 402) / 38) * ease((507 - ty) / 44)
    if (back > 0)
      return [
        side === 1 ? mix(h, 418 + 0.3 * (dx - 402), back) : 510 - mix(h, 418 + 0.3 * (dx - 402), back),
        mix(ty, 295 + (ty - 347) * 0.39, back),
      ]
    return [side === 1 ? h : 510 - h, ty]
  }
  function pixels(tex) {
    const c = document.createElement('canvas')
    c.width = 1122
    c.height = 1402
    const ctx = c.getContext('2d')
    ctx.drawImage(tex.image, 0, 0)
    return ctx.getImageData(0, 0, c.width, c.height).data
  }
  const views = [pixels(left), pixels(right)]
  // Blend the visible cheeks into the corresponding calibrated three-quarter view
  // where the frontal camera is grazing the surface.
  const faceCanvas = document.createElement('canvas')
  faceCanvas.width = 1122
  faceCanvas.height = 1402
  const faceCtx = faceCanvas.getContext('2d')
  const facialMap = faceCtx.createImageData(1122, 1402)
  facialMap.data.set(front)
  function weight(x, y) {
    const edge = 178 - 0.024 * (y - 390) - 0.00125 * max(0, y - 420) ** 2
    return ease((abs(x - 253) - edge + 29) / 30) * ease((y - 260) / 82) * ease((656 - y) / 82)
  }
  const offset = (x, y) => 4 * (1122 * (180 + Math.round(y)) + 312 + Math.round(x))
  // Unwrap along the cheek arc to retain resolution at grazing angles.
  // Invert the chart triangle by triangle, then sample all three cameras.
  const { position, uv: faceUV } = facialMesh.geometry.attributes
  const coords = Array.from({ length: position.count }, (_, i) => {
    const x = 254 + 244 * position.getX(i),
      y = 422 - 244 * position.getY(i),
      z = 244 * position.getZ(i)
    const chartX = x + Math.sign(x - 254) * 0.88 * max(0, 134 - z) * ease((abs(x - 254) - 85) / 55)
    faceUV.setXY(i, ...uv(chartX, y))
    return [chartX, y, x, z]
  })
  const covered = new Uint8Array(1122 * 1402)
  for (let i = 0; i < indices.length; i += 3) {
    const [[ax, ay, fx, az], [bx, by, gx, bz], [cx, cy, hx, cz]] = indices
      .slice(i, i + 3)
      .map((k) => coords[k])
    const det = (by - cy) * (ax - cx) + (cx - bx) * (ay - cy)
    if (abs(det) < 0.001) continue
    for (let y = Math.ceil(min(ay, by, cy)); y <= max(ay, by, cy); y++)
      for (let u = Math.ceil(min(ax, bx, cx)); u <= max(ax, bx, cx); u++) {
        const a = ((by - cy) * (u - cx) + (cx - bx) * (y - cy)) / det
        const b = ((cy - ay) * (u - cx) + (ax - cx) * (y - cy)) / det
        if (a < 0 || b < 0 || a + b > 1) continue
        const x = fx * a + gx * b + hx * (1 - a - b),
          z = az * a + bz * b + cz * (1 - a - b)
        const side = x > 254 ? 1 : -1,
          w = weight(x, y)
        const [sx, sy] = project(x, y, z, side)
        const from = views[side === 1 ? 1 : 0]
        const dest = offset(u, y)
        covered[dest / 4] = 1
        for (let c = 0; c < 3; c++)
          facialMap.data[dest + c] = mix(front[offset(x, y) + c], from[offset(sx, sy) + c], w)
      }
  }
  // Bleed the border a few pixels for mip filtering at the temples.
  for (let y = 190; y < 695; y++)
    for (const side of [-1, 1]) {
      for (let u = 254 + 340 * side; abs(u - 254) > 106; u -= side) {
        const k = offset(u, y)
        if (!covered[k / 4]) continue
        for (let n = 1; n <= 5; n++) facialMap.data.copyWithin(k + 4 * n * side, k, k + 4)
        break
      }
    }
  faceCtx.putImageData(facialMap, 0, 0)
  facialMesh.material = skin.clone()
  facialMesh.material.map = new T.CanvasTexture(
    detailedSkin(faceCanvas, faceReference, data.macro, edges, coords, indices, faceUV, oval),
  )
  facialMesh.material.map.colorSpace = T.SRGBColorSpace
  facialMesh.material.map.anisotropy = 8
  refineLips(facialMesh, coords)
  const chart = document.createElement('canvas')
  chart.width = 2160
  chart.height = 420
  const pen = chart.getContext('2d'),
    rgba = pen.createImageData(chart.width, chart.height)
  const pos = scalp.geometry.attributes.position
  for (let j = 0; j < chart.height; j++)
    for (let i = 0; i < chart.width; i++) {
      const u = (i / (chart.width - 1)) * 432,
        v = (j / (chart.height - 1)) * 26
      const k = min(431, Math.floor(u)),
        n = min(25, Math.floor(v))
      const a = n * 433 + k
      function sample(d) {
        const get = (q) => pos.array[q * 3 + d]
        return mix(mix(get(a), get(a + 1), u - k), mix(get(a + 433), get(a + 434), u - k), v - n)
      }
      const x = 254 + sample(0) * 244,
        y = 422 - sample(1) * 244,
        z = sample(2) * 244
      const side = x > 254 ? 1 : -1
      const [tx, ty] = project(x, y, z, side)
      const inset = ease((y - 255) / 95) * (1 - ease((y - 390) / 40))
      const idx = offset(mix(x, max(82, min(428, x)), inset), y),
        idx2 = offset(tx, ty)
      const view = views[side === 1 ? 1 : 0]
      const amount = ease((v - 1) / 14) * ease((abs(x - 254) - 155) / 55) + ease((v - 16) / 10) * 0.78
      const w = max(
        clamp(amount),
        weight(x, y),
        ease((y - 318) / 65) * ease((abs(x - 254) - 127) / 34) * ease((v - 1) / 5),
      )
      const dest = (j * chart.width + i) * 4
      const chinFade = ease((y - 657) / 33) * ease((v - 3) / 17)
      const beard = offset(x, min(683 - 0.004 * (x - 246) ** 2, y))
      for (let c = 0; c < 3; c++)
        rgba.data[dest + c] = mix(mix(front[idx + c], view[idx2 + c], w), front[beard + c] * 0.81, chinFade)
      rgba.data[dest + 3] = 255
    }
  pen.putImageData(rgba, 0, 0)
  const atlas = new T.CanvasTexture(chart)
  atlas.colorSpace = T.SRGBColorSpace
  atlas.anisotropy = 8
  scalp.material.map = atlas
  for (let j = 0; j <= 26; j++)
    for (let i = 0; i <= 432; i++) scalp.geometry.attributes.uv.setXY(433 * j + i, i / 432, 1 - j / 26)
  // The two side views supply the temples and each ear. The unseen occiput
  // is interpolated in depth. Close the back around a shared sagittal curve.
  const panels = []
  for (const side of [-1, 1]) {
    const sideMat = material({ map: side === 1 ? right : left, vertexColors: true })

    const spine = [
      [260, 88, -20],
      [257, 93, -100],
      [255, 108, -156],
      [255, 138, -210],
      [255, 163, -254],
      [255, 235, -278],
      [255, 310, -285],
      [255, 374, -277],
      [255, 424, -263],
      [254, 481, -236],
      [253, 527, -195],
      [251, 561, -160],
      [249, 598, -122],
      [248, 626, -76],
      [246, 651, -25],
      [245, 674, 21],
      [244, 691, 55],
      [243, 698, 80],
      [242, 702, 98],
    ]
    const rearMesh = patch(
      skull,
      'Side ' + side,
      216,
      30,
      (u, v, o) => {
        const along = side === 1 ? u / 2 : 1 - u / 2

        const a = outer(along, o),
          b = line(spine, u)
        const p = lerp(a, b, 1 - cos((v * PI) / 2))
        const delta = landmark(152, o)
        p[1] += (delta[1] - points[152][1]) * ease((u - 0.68) / 0.32) * (1 - cos((v * PI) / 2))
        p[2] = mix(a[2], b[2] + (delta[2] - points[152][2]) * ease((u - 0.68) / 0.32), sin((v * PI) / 2))
        const [x, y] = project(...p, side)
        return [...p, x, y, 1 - 0.12 * ease(v * 1.9)]
      },
      rimChannels,
      sideMat,
    )
    panels.push(rearMesh)
    // Bake a separate chart for each half using the same posterior field.
    const rear = document.createElement('canvas')
    rear.width = 865
    rear.height = 481
    const brush = rear.getContext('2d'),
      paint = brush.createImageData(rear.width, rear.height)
    const attrs = rearMesh.geometry.attributes
    for (let j = 0; j < rear.height; j++)
      for (let i = 0; i < rear.width; i++) {
        const u = i / 4,
          v = j / 16
        const k = min(215, Math.floor(u)),
          n = min(29, Math.floor(v)),
          idx = n * 217 + k
        const coord = (c) => {
          const at = (q) => attrs.position.array[3 * q + c]
          return mix(mix(at(idx), at(idx + 1), u - k), mix(at(idx + 217), at(idx + 218), u - k), v - n)
        }
        const x = 254 + 244 * coord(0),
          y = 422 - 244 * coord(1),
          z = 244 * coord(2)
        const [sx, sy] = project(x, y, z, side)
        // The underside faces away from both side cameras. Carry the
        // photographed stubble under the chin instead of projecting the throat.
        const under = ease((y - 640) / 43) * ease((112 - abs(x - 249)) / 56)
        const beard = offset(248 + (x - 249) * 0.84, 655 + 0.4 * (z - 60) - 0.0028 * (x - 249) ** 2)
        const pix = offset(sx, sy),
          view = views[side === 1 ? 1 : 0]
        const tone = z < -19 ? backTone(x, y, z, views[0]) : 0
        const rearMix = details.rear ? ease((-z - 78) / 103) * ease((610 - y) / 75) : 0
        // The rear camera is almost tangent here. Continue the short hairs
        // immediately behind the ear using the edge of its close-up.
        const temporal = side === 1 ? details.earA : details.earB
        const detailWeight = temporal
          ? ease((-z - 31) / 48) * ease((y - 190) / 108) * ease((439 - y) / 62) * 0.78
          : 0
        const clipX = side === 1 ? 319 : 70
        const detailX =
          clipX + side * (0.33 * (-z - 45) + 17 * ease((361 - y) / 65) - 39 * ease((y - 407) / 63))
        const detailY = max(7, 156 + (y - 415) * 0.65)
        const shortHair = temporal
          ? 4 *
            (Math.round((detailX * temporal.width) / 390) +
              temporal.width * Math.round((detailY * temporal.width) / 390))
          : 0
        const grain = sin(72 * x + sin(55 * y + z) * 31)
        const blend = ease((-z - 19) / 80)
        const line = 398 + 163 * ease((-z - 26) / 122) + 12 * grain - 18 * ease((-z - 150) / 65)
        const hair = ease((line - y) / 86)
        const q = 4 * (i + j * rear.width)
        for (let c = 0; c < 3; c++) {
          const skin = [197, 132, 101][c] + grain * 5
          const rgb = mix(skin, tone * [1, 0.683, 0.475][c], hair)
          const shadow = gauss(z + 57, 36) * gauss(y - 441, 59) * ease((abs(x - 254) - 145) / 23)
          paint.data[q + c] = mix(
            mix(
              mix(
                mix(view[pix + c], rgb, blend),
                temporal ? temporal.data[shortHair + c] * 0.88 : 0,
                detailWeight,
              ),
              rearMix ? rearPixel(details.rear, x, y, c) : 0,
              rearMix,
            ) *
              (1 - 0.23 * shadow),
            front[beard + c] * 0.71,
            under,
          )
        }
        paint.data[q + 3] = 255
      }
    brush.putImageData(paint, 0, 0)
    rearMesh.material = sideMat.clone()
    rearMesh.material.map = new T.CanvasTexture(rear)
    rearMesh.material.map.colorSpace = T.SRGBColorSpace
    for (let j = 0; j <= 30; j++)
      for (let i = 0; i <= 216; i++) attrs.uv.setXY(j * 217 + i, i / 216, 1 - j / 30)
    // Traced in the two three-quarter portraits, in a common mirrored frame.
    // The closed shell runs from the concha over the rolled helix to the mastoid.
    const rightEar = side === 1
    const outline = rightEar
      ? [
          [365, 416],
          [392, 397],
          [412, 386],
          [436, 377],
          [451, 386],
          [460, 408],
          [454, 435],
          [448, 458],
          [433, 478],
          [414, 494],
          [392, 505],
          [371, 515],
          [358, 509],
          [355, 482],
          [361, 445],
        ]
      : [
          [360, 411],
          [385, 393],
          [405, 383],
          [429, 374],
          [445, 384],
          [455, 410],
          [451, 434],
          [442, 458],
          [427, 481],
          [405, 495],
          [385, 506],
          [366, 514],
          [354, 504],
          [352, 480],
          [356, 445],
        ]
    const rimCurve = new T.CatmullRomCurve3(
      outline.map(([x, y]) => new T.Vector3(x, y, 0)),
      true,
    )
    const perimeter = Array.from({ length: 120 }, (_, i) => rimCurve.getPoint(i / 120))
    const cx = rightEar ? 404 : 395
    const ear = patch(
      skull,
      'Sculpted auricle ' + side,
      120,
      96,
      (u, v) => {
        const edge = perimeter[Math.round(120 * u) % 120]
        const radius = sin(PI * v)
        const x = mix(cx, edge.x, radius),
          y = mix(445, edge.y, radius)
        const dx = x - cx,
          dy = y - 445
        const spot = (a, b, w, h) => gauss(dx - a, w) * gauss(dy - b, h)
        const outer = ease((dx + 28 - 0.34 * dy) / 27)
        const rim = 11 * gauss(radius - 0.888, 0.103) * outer
        const bowl = -10 * spot(-1, 0, 17, 23) - 5 * spot(-12, 22, 9, 8)
        const ridge = 10 * gauss(dx - 25 + 0.023 * dy + 0.012 * dy * dy, 7) * gauss(dy + 2, 32)
        const fork = 7 * gauss(dy + 26 - 0.44 * dx, 5) * gauss(dx - 9, 13) + 6 * spot(20, -34, 8, 13)
        const tragus = 11 * spot(-16, 4, 7, 13) + 7 * spot(-4, 26, 8, 6)
        const lobe = 10 * spot(-22, 42, 20, 16)
        const relief = rim + bowl + ridge + fork + tragus + lobe
        const t = cos(PI * v)
        const depth = 17 * t + relief * ease(t * 5) - 4 * ease(-t * 3)
        const lateral =
          0.39 * dx +
          0.92 * depth -
          6 * ease((dy - 22) / 40) -
          14 * ease((-dx - 13) / 19) -
          13 * ease((-dx + 0.37 * dy - 9) / 16) * ease((radius - 0.56) / 0.44)
        const z = -19 - 0.92 * dx + 0.39 * depth - 0.09 * dy
        const tx = rightEar ? x : 510 - x
        return [
          (rightEar ? 437 : 69) + side * lateral,
          y + (rightEar ? 1 : -5),
          z,
          tx,
          y,
          0.97 - 0.34 * ease(-t * 4) - 0.17 * spot(-6, 7, 16, 19),
        ]
      },
      {},
      sideMat,
      false,
    )
    // The pinna folds back on itself. Use a separate chart on its reverse
    // to keep the canal and cartilage highlights on the front only.
    const earMap = document.createElement('canvas')
    earMap.width = 481
    earMap.height = 385
    const earCtx = earMap.getContext('2d'),
      image = earCtx.createImageData(481, 385)
    const attr = ear.geometry.attributes.uv
    const photo = views[rightEar ? 1 : 0]
    // Correspondences around the photographed helix in 390 px wide crops.
    const earDetail = rightEar ? details.earA : details.earB
    const trace = rightEar
      ? [
          [137, 161],
          [178, 131],
          [208, 107],
          [250, 94],
          [285, 108],
          [308, 161],
          [301, 210],
          [289, 256],
          [263, 299],
          [225, 326],
          [177, 353],
          [141, 373],
          [119, 364],
          [122, 318],
          [132, 240],
        ]
      : [
          [250, 152],
          [219, 118],
          [195, 97],
          [166, 86],
          [129, 99],
          [93, 147],
          [91, 200],
          [105, 246],
          [127, 286],
          [160, 315],
          [201, 339],
          [238, 360],
          [268, 354],
          [274, 312],
          [258, 234],
        ]
    const outlineDetail = new T.CatmullRomCurve3(
      trace.map(([x, y]) => new T.Vector3(x, y, 0)),
      true,
    )
    const contours = Array.from({ length: 481 }, (_, i) => outlineDetail.getPoint(i / 480))

    for (let j = 0; j <= 384; j++)
      for (let i = 0; i <= 480; i++) {
        const row = min(95, Math.floor(j / 4)),
          col = min(119, Math.floor(i / 4))
        const uvAt = (get) => {
          const pair = (r) => mix(get(r * 121 + col), get(r * 121 + col + 1), i / 4 - col)
          return mix(pair(row), pair(row + 1), j / 4 - row)
        }
        const x = uvAt((k) => attr.getX(k)) * 1122 - 312,
          y = (1 - uvAt((k) => attr.getY(k))) * 1402 - 180
        const source = offset(x, y)
        const skin = offset(
          (rightEar ? 332 : 177) + 0.43 * (x - (rightEar ? 405 : 105)),
          434 + 0.62 * (y - 445),
        )
        const q = 4 * (481 * j + i)
        const r = sin((PI * j) / 384)
        const pt = contours[i]
        const close = earDetail
          ? 4 *
            (Math.round((mix(rightEar ? 219 : 175, pt.x, r) * earDetail.width) / 390) +
              earDetail.width * Math.round((mix(rightEar ? 221 : 216, pt.y, r) * earDetail.width) / 390))
          : 0
        const frontWeight = earDetail
          ? (1 - ease((j - 179) / 25)) *
            (0.89 - 0.79 * ease((r - 0.34) / 0.49) * ease((rightEar ? 210 - pt.x : pt.x - 183) / 54))
          : 0
        const backWeight = details.rear ? ease((j - 192) / 60) : 0
        const reverse = offset(
          rightEar ? 61 + (x - 403) * 0.245 : 439 + (x - 107) * 0.24,
          422 + (y - 445) * 0.71,
        )
        for (let k = 0; k < 3; k++)
          image.data[q + k] = mix(
            mix(photo[source + k], earDetail ? earDetail.data[close + k] : 0, frontWeight),
            mix(
              photo[skin + k] * [1, 0.89, 0.89][k],
              backWeight ? details.rear.data[reverse + k] : 0,
              backWeight,
            ),
            ease((j - 190) / 36),
          )
        image.data[q + 3] = 255
      }
    earCtx.putImageData(image, 0, 0)
    ear.material = sideMat.clone()
    ear.material.map = new T.CanvasTexture(earMap)
    ear.material.map.colorSpace = T.SRGBColorSpace
    for (let j = 0; j <= 96; j++)
      for (let i = 0; i <= 120; i++) attr.setXY(j * 121 + i, i / 120, 1 - j / 96)
  }
  // Horizontal sections in portrait pixels: height, half width, throat, nape.
  const sections = [
    [409, 91, -7, -179],
    [460, 117, 10, -208],
    [487, 128, 25, -221],
    [520, 136, 43, -212],
    [555, 138, 51, -201],
    [602, 139, 55, -197],
    [650, 141, 57, -202],
    [677, 147, 58, -211],
    [694, 155, 60, -222],
    [714, 184, 64, -238],
    [735, 222, 70, -253],
    [760, 270, 81, -268],
    [800, 349, 116, -286],
    [840, 424, 151, -299],
    [880, 490, 177, -312],
    [930, 525, 202, -322],
    [985, 551, 217, -330],
    [1220, 556, 225, -337],
  ]
  // Hermite sections keep the slope continuous at the base of the neck.
  function section(y) {
    const k = max(
      1,
      sections.findIndex((p) => p[0] >= y),
    )
    const a = sections[k - 1],
      b = sections[k],
      lo = sections[max(0, k - 2)],
      hi = sections[min(sections.length - 1, k + 1)]
    const h = b[0] - a[0],
      t = (y - a[0]) / h
    return a.map(
      (x, i) =>
        mix(x, b[i], ease(t)) +
        h *
          t *
          (1 - t) *
          (((1 - t) * (b[i] - lo[i])) / (b[0] - lo[0]) - (t * (hi[i] - x)) / (hi[0] - a[0])),
    )
  }
  function neckline(a) {
    return (
      660 +
      46 * gauss(a, 1.59) +
      150 / (1 + (a / 0.525) ** 2) +
      (details.rear ? 52 * ease((a - 1.45) / 1.4) : 0)
    )
  }
  // Align a ring of vertices with each edge of the crew neck.
  function heightAt(v, a) {
    const seam = neckline(a)
    if (v < 0.54) return mix(409, seam, v / 0.54)
    if (v < 0.64) return seam + (v - 0.54) * 340
    return mix(seam + 34, 1220, (v - 0.64) / 0.36)
  }
  const neckSkin = skin.clone()
  const cols = 288,
    rows = 200
  const torso = patch(
    body,
    'Neck and shoulders',
    cols,
    rows,
    (u, v, o) => {
      const y = heightAt(v, abs((u - 0.5) * 2 * PI)),
        [, width, frontZ, rearZ] = section(y)
      const angle = (u - 0.5) * 2 * PI,
        a = abs(angle),
        sn = sin(angle),
        cs = cos(angle)
      const collar = y - neckline(a)
      const skinWeight = 1 - ease((collar + 22) / 22)
      const follow = ease((715 - y) / 209) * skinWeight
      const twist = (o.neckRight || 0) - (o.neckLeft || 0)
      const yaw = twist * 0.65 * follow
      // Sternocleidomastoid from behind the ear towards the collarbone.
      const tendon = 1.52 - 0.0046 * (y - 500)
      const sternum = gauss(a - tendon, 0.205) * gauss(y - 632, 118)
      const nape = (gauss(a - 2.64, 0.32) * 8 - 3 * gauss(PI - a, 0.15)) * gauss(y - 587, 102)
      const larynx = gauss(a, 0.205) * (8 * gauss(y - 736, 18) - 3 * gauss(y - 757, 14))
      const [bulge, slide] = neckOffset(angle, y, o)
      const relief = skinWeight * (sternum * 7 + nape + larynx + bulge)
      const rib = ease(collar / 5) * (3 + 1.5 * gauss(collar - 6, 5)) * (1 - ease((collar - 22) / 9))
      const rearWidth = details.rear ? ease((a - 1.44) / 0.73) : 0
      const x =
        250 +
        (mix(
          width,
          149 + max(0, y - 681) * 0.74,
          rearWidth * ease((y - 500) / 64) * (1 - ease((y - 720) / 140)),
        ) +
          relief +
          rib) *
          sn
      const z = (frontZ + rearZ) * 0.5 + ((frontZ - rearZ) * 0.5 + relief + rib) * cs
      const pitch = (o.neckNod || 0) * 0.09 * follow,
        roll = (o.neckTilt || 0) * 0.07 * follow
      const p = new T.Vector3(x - 254, 566 - y - skinWeight * slide, z + 19.52).applyEuler(
        new T.Euler(pitch, yaw, roll),
      )
      const shirt = ease((y - 715) / 138)
      const shoulder = shirt * gauss(y - 910, 164)
      p.y += shoulder * (7.2 * (o.inhale || 0) + 15 * sn * (o.shoulderShift || 0))
      p.z += shirt * (o.inhale || 0) * 11 * Math.max(0, cs) + 16 * shoulder * sn * (o.shoulderShift || 0)
      p.x += shirt * sn * 2.5 * (o.inhale || 0)
      const shade =
        1 -
        skinWeight *
          (0.54 * gauss(a, 1.66) * (1 - ease((y - 582 - 80 * cs) / 86)) +
            0.13 * gauss(a - tendon - 0.28, 0.19) * gauss(y - 610, 120) +
            0.11 * gauss(collar, 6))
      return [254 + p.x, 566 - p.y, p.z - 19.52, x, y, shade]
    },
    {
      // Interpolate the odd and even parts separately so the neck keeps
      // its radius between the two extreme rotation targets.
      neckRight: (s) => 0.5 * ((1 - cos(s.yaw)) / (1 - cos(0.65)) + sin(s.yaw) / sin(0.65)),
      neckLeft: (s) => 0.5 * ((1 - cos(s.yaw)) / (1 - cos(0.65)) - sin(s.yaw) / sin(0.65)),
      neckNod: (s) => s.pitch / 0.09,
      neckTilt: (s) => s.roll / 0.07,
      ...neckMuscles,
      inhale: (s) => s.motion?.breath ?? 0,
      shoulderShift: (s) => s.motion?.shoulder ?? s.motion?.shift ?? 0,
    },
    neckSkin,
  )
  const cloth = document.createElement('canvas')
  cloth.width = 2457
  cloth.height = 1001
  const brush = cloth.getContext('2d'),
    texels = brush.createImageData(cloth.width, cloth.height)
  for (let j = 0; j < cloth.height; j++) {
    for (let i = 0; i < cloth.width; i++) {
      const angle = (i / (cloth.width - 1) - 0.5) * 2 * PI,
        a = abs(angle),
        sn = sin(angle),
        cs = cos(angle)
      const y = heightAt(j / 1000, a),
        [, width] = section(y)
      const x = 250 + width * sn
      const collar = y - neckline(a)
      const q = 4 * (j * cloth.width + i)
      // Use the strip below each ear from the matching angled portrait.
      const across = ease((angle + 0.42) / 0.84)
      const sx = 258 - 65 * a + 3 * sin(a * 5)
      const sy = 626 + 0.81 * (y - 630) + 42 * ease((1.63 - a) / 0.75)
      const sampleL = offset(max(131, sx), max(557, min(794, sy))),
        sampleR = offset(510 - max(131, sx), max(557, min(794, sy)))
      const chin = 718 - 82 * min(1, abs(x - 250) / 147) ** 2
      const frontal = ease((y - chin + 9) / 24) * (1 - ease((a - 0.48) / 0.92)) * ease((-collar - 4) / 26)
      const throat = offset(x, y)
      const back = ease((a - 1.54) / 0.59)
      const grain = sin(x * 3.3 + sin(y * 21.8 + sn * 163) * 83)
      const strand =
        grain * 9 + 5 * sin(22 * angle + y * 0.03) + 3 * sin(130 * angle + 7 * sin(13 * angle) + 0.08 * y)
      const fade = ease((a - 1.48) / 0.5) * ease((544 - y + strand) / 74)
      const muscle = gauss(a - 2.59 + 0.0018 * (y - 540), 0.23)
      const centre = gauss(a - PI, 0.18)
      const contour =
        1 + 0.054 * muscle - 0.072 * centre - 0.06 * gauss(a - 2.1, 0.18) - 0.115 * gauss(y - 526, 36)
      const detail = offset(148 + 12 * sin(angle * 4) + 6 * sin(y * 0.023), 639 + 0.55 * (y - 550))
      const rearWeight = details.rear ? ease((a - 1.52) / 1.03) : 0
      const rx = 249 - sn * (collar < 0 ? min(width, 144) : min(width, 169 + max(0, collar - 40) * 1.39))
      const ry = mix(y, 723 - 17 * sn * sn + collar, ease((y - 530) / 143))
      const rearTex = offset(rx, ry)
      const tone = fade ? backTone(250 + sn * 134, y, -202, views[0]) : 0
      const clothX = (angle + PI) * 450
      const fabric = offset(246 + abs((clothX % 948) - 474) - 237, 944 + 0.45 * (y - 700))
      const original = ease((collar - 26) / 36) * (1 - ease((a - 0.87) / 0.51)) * ease((y - 857) / 34)
      const ridge = 1 + 0.098 * cos(2 * (128 * angle + 155 * Math.atan(2.2 * angle))) + 0.042 * grain
      const knit =
        mix(ridge, 1, ease((collar - 23) / 9)) *
        (1 - 0.3 * gauss(collar - 31, 1.9) + 0.16 * gauss(collar - 27, 2.8))
      for (let c = 0; c < 3; c++) {
        const nape =
          ([190, 127, 97][c] + grain * 4 + 0.39 * (views[0][detail + c] - [189, 125, 95][c])) * contour
        const side = mix(mix(views[0][sampleL + c], views[1][sampleR + c], across), nape, back)
        const skin = mix(mix(side, front[throat + c], frontal), tone * [1, 0.683, 0.475][c], fade)
        const shirt = mix(front[fabric + c] * knit, front[throat + c], original)
        const originalColor = mix(skin, shirt, ease((collar + 1.4) / 3.3))
        texels.data[q + c] = mix(
          originalColor,
          rearWeight
            ? details.rear.data[rearTex + c] *
                (1 - [0.145, 0.088, 0.047][c] * ease((5 - collar) / 6) * ease((y - 475) / 55))
            : 0,
          rearWeight,
        )
      }
      texels.data[q + 3] = 255
    }
  }
  brush.putImageData(texels, 0, 0)
  neckSkin.map = new T.CanvasTexture(cloth)
  neckSkin.map.colorSpace = T.SRGBColorSpace
  neckSkin.map.anisotropy = 8
  for (let j = 0; j <= rows; j++)
    for (let i = 0; i <= cols; i++)
      torso.geometry.attributes.uv.setXY(j * (cols + 1) + i, i / cols, 1 - j / rows)
  let hands
  function update(s, t, turn = 0, capture = false) {
    const motion = s.motion
    if (s.hands && !hands) hands = handRig(body)
    hands?.(s.hands ? s : {}, t)
    const glance = motion ? 0 : gauss((t % 16.4) - 4.45, 0.36) - 0.7 * gauss((t % 16.4) - 11.25, 0.27)
    const state = {
      ...s,
      cheek: s.cheek ?? s.smile,
      lift: s.brows?.lift ?? 0,
      tilt: s.brows?.tilt ?? 0,
      question: s.brows?.question ?? 0,
      tongue: s.tongue ?? articulation(s.shape, 0, 0.15 * s.shape[1], s.shape[4]),
      lids: motion?.lids ?? [blinkAt(s.blinkTime ?? t, 0), blinkAt(s.blinkTime ?? t, 1)],
      gazeX:
        0.78 * s.look -
        0.77 * s.think +
        0.44 * glance +
        (motion?.gx ?? 0.04 * sin(3.7 * t)) -
        (s.tracking ? -s.tracking.gazeX : 0.78 * Math.tanh(1.95 * turn)),
      gazeY: (s.tracking?.gazeY ?? 0) + (motion?.gy ?? 0) - 0.84 * s.think + 0.12 * s.nod + 0.26 * glance,
    }
    body.position.set(
      0.104 * (motion?.shift ?? 0),
      0.014 * (motion?.breath ?? 0),
      0.115 * (motion?.lean ?? 0),
    )
    body.rotation.x = motion ? -0.045 * motion.lean - (s.posture === 'seated' ? 0.052 : 0) : 0
    body.rotation.z = motion ? -0.025 * motion.shift : 0
    if (motion) {
      body.rotation.y = turn * 0.31 + motion.yaw * 0.27
      pivot.rotation.set(
        motion.nod - 0.033 * s.think + 0.019 * motion.lean,
        0.69 * turn + 0.73 * motion.yaw + 0.082 * s.look - 0.074 * s.think,
        motion.tilt - 0.028 * s.think + 0.011 * state.cheek,
      )
      state.gazeX -= 0.8 * Math.tanh(1.7 * motion.yaw)
    } else {
      body.position.y = 0.009 * sin(t * 1.95)
      body.rotation.y = turn * 0.31 + 0.006 * sin(t * 0.78)
      pivot.rotation.set(
        0.013 * sin(t * 1.61) + 0.023 * s.nod - 0.033 * s.think,
        0.69 * turn + 0.023 * sin(t * 0.96) + 0.082 * s.look - 0.074 * s.think,
        0.009 * sin(t * 1.25) - 0.028 * s.think + 0.011 * state.cheek,
      )
    }
    // The head is parented to the torso. Cancel the static torso rotation
    // at the neck so both requested orientations use the same forward axis.
    if (s.pose) {
      const {
        bodyYaw = 0,
        bodyPitch = 0,
        bodyRoll = 0,
        headYaw = 0,
        headPitch = 0,
        headRoll = 0,
        x = 0,
        y = 0,
      } = s.pose
      const d = PI / 180
      const orient = (pitch, yaw, roll) =>
        new T.Quaternion().setFromEuler(new T.Euler(pitch * d, yaw * d, -roll * d, 'YXZ'))
      const torsoPose = orient(bodyPitch, bodyYaw, bodyRoll)
      const headPose = orient(headPitch, headYaw, headRoll)
      // Keep the neck joint in place when rotating the shoulders.
      body.position.add(
        pivot.position
          .clone()
          .sub(pivot.position.clone().applyQuaternion(torsoPose))
          .applyQuaternion(body.quaternion),
      )
      body.quaternion.multiply(torsoPose)
      pivot.quaternion.premultiply(torsoPose.invert().multiply(headPose))
      body.position.x += (7.66 * x) / 100
      body.position.y += (4.31 * y) / 100
    }
    state.pitch = pivot.rotation.x
    state.yaw = pivot.rotation.y
    state.roll = pivot.rotation.z
    for (const fn of controls) fn(state)
    if (showMuscles) anatomy.update()
    strands.update(t, pivot.rotation.y + body.rotation.y, capture)
  }
  function clip(at, duration) {
    const tracks = [...meshes, ...strands.tracks()]
      .filter((m) => m.morphTargetInfluences)
      .map((m) => [m, 'morphTargetInfluences', []])
    tracks.push([pivot, 'quaternion', []], [body, 'quaternion', []], [body, 'position', []])
    const times = []
    for (let i = 0; i <= Math.ceil(duration * 60); i++) {
      const t = Math.min(duration, i / 60)
      times.push(t)
      update(at(t), t)
      for (const [m, k, arr] of tracks) arr.push(...m[k])
    }
    update(at(0), 0)
    return new T.AnimationClip(
      'Matthew',
      duration,
      tracks.map(([m, k, arr]) => {
        const Class =
          k === 'quaternion'
            ? T.QuaternionKeyframeTrack
            : k === 'position'
              ? T.VectorKeyframeTrack
              : T.NumberKeyframeTrack
        return new Class(m.uuid + '.' + k, times, arr)
      }),
    )
  }
  const groom = hair(skull, front, views, details)
  const strands = strandGroom(skull, facialMesh, panels)
  facialMesh.receiveShadow = true
  groom[0].receiveShadow = true
  const crownMaterial = groom[0].material
  const materials = meshes.map((m) => m.material)
  const clay = material({ color: 0xabc4bc })
  const slate = material({ color: 0x627477 })
  let anatomy,
    showMuscles = false
  function inspect(enabled, muscles = false, hairOnly = false) {
    strands.hide(enabled && !hairOnly, hairOnly)
    showMuscles = muscles
    if (muscles) anatomy ??= muscleView(facialMesh, torso, heightAt, cols, rows)
    anatomy?.visible(muscles)
    const surface = muscles || hairOnly ? slate : clay
    groom[0].material = hairOnly ? slate : enabled ? surface : crownMaterial
    groom[1].visible = !enabled
    groom[2].visible = !enabled
    meshes.forEach((m, i) => {
      if (m.name.startsWith('Lash fringe')) m.visible = !enabled
      m.material = enabled ? surface : materials[i]
    })
  }
  return { root, update, clip, inspect, hairQuality: strands.quality }
}
