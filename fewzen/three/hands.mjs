// Upper-body shot. Dimensions in portrait pixels, with +Y up and +Z towards the lens.
// The upper arms are inside the sleeve silhouette. Elbows stay below the crop.
import { T } from './graphics.mjs'
const clamp = (x) => Math.max(0, Math.min(1, x))
const ease = (x) => clamp(x) ** 2 * (3 - 2 * clamp(x))
const Y = new T.Vector3(0, 1, 0)
function joint(parent, name, x = 0, y = 0, z = 0) {
  const node = new T.Group()
  node.name = name
  node.position.set(x, y, z)
  parent.add(node)
  return node
}

// Elliptical cross sections. Each ring has its own centre and tissue shading.
function surface(parent, name, profile, material) {
  const geo = new T.BufferGeometry(),
    points = [],
    indices = [],
    colors = []
  const rings = new T.CatmullRomCurve3(
    profile.map(([y, w, d]) => new T.Vector3(w, y, d)),
    false,
    'catmullrom',
    0.45,
  )
  const n = 32,
    count = (profile.length - 1) * 4
  for (let i = 0; i <= count; i++) {
    const { x: w, y, z: d } = rings.getPoint(i / count)
    const k = Math.min(profile.length - 2, Math.floor(i / 4)),
      f = i / 4 - k
    const value = (j, base) => (profile[k][j] ?? base) * (1 - f) + (profile[k + 1][j] ?? base) * f
    for (let j = 0; j < n; j++) {
      const angle = (2 * Math.PI * j) / n
      points.push(w * Math.sin(angle) + value(3, 0), y, d * Math.cos(angle) + value(4, 0))
      const shade = value(5, 1) * (0.95 + 0.05 * Math.cos(angle))
      colors.push(shade, shade, shade)
      const a = i * n + j,
        b = i * n + ((j + 1) % n)
      if (i < count) indices.push(a, b, b + n, a, b + n, a + n)
    }
  }
  geo.setAttribute('position', new T.Float32BufferAttribute(points, 3))
  geo.setAttribute('color', new T.Float32BufferAttribute(colors, 3))
  geo.setIndex(indices)
  geo.computeVertexNormals()
  const mesh = new T.Mesh(geo, material)
  mesh.name = name
  parent.add(mesh)
  return mesh
}

function digit(parent, index, length, radius, x, y, z, skin, nail) {
  const base = joint(parent, 'Digit ' + index, x, y, z)
  const joints = []
  let anchor = base
  const lengths = index === 0 ? [0.56, 0.44] : [0.46, 0.31, 0.23]
  for (const [j, fraction] of lengths.entries()) {
    const l = length * fraction,
      r = radius * (1 - 0.085 * j),
      last = j === lengths.length - 1
    const bone = joint(anchor, 'Phalanx ' + index + '-' + j)
    joints.push(bone)
    surface(
      bone,
      'Finger',
      [
        [-0.82 * r, 0.02, 0.02],
        [-0.52 * r, r * 0.84, r * 0.81],
        [-0.16 * r, r, r * 0.97, 0, 0, 0.76],
        [0, r * 1.02, r * 0.99, 0, 0, 0.87],
        [0.15 * r, r, r * 0.99, 0, 0, 0.81],
        [l * 0.35, r * 0.96, r * 0.94],
        [l * 0.78, r * 0.9, r * 0.88],
        [l, r * 0.86, r * 0.84, 0, 0, last ? 1 : 0.88],
        [l + 0.57 * r, r * 0.67, r * 0.66],
        [l + 0.8 * r, 0.01, 0.01],
      ],
      skin,
    )
    if (last) {
      const tip = new T.Mesh(new T.SphereGeometry(1, 20, 12), nail)
      tip.scale.set(0.62 * r, 0.79 * r, 0.18 * r)
      tip.position.set(0, l - 0.12 * r, 0.78 * r)
      bone.add(tip)
    }
    anchor = joint(bone, 'Knuckle', 0, l, 0)
  }
  return (opening) => {
    base.rotation.z = index === 0 ? 1.1 - 0.26 * opening : (index - 2.35) * (-0.06 + 0.031 * opening)
    base.rotation.y = index === 0 ? -0.68 : 0
    for (const [j, bone] of joints.entries()) {
      const curl = index === 0 ? 0.18 : 0.17 + index * 0.05
      bone.rotation.x = -(curl + (1 - opening) * (0.5 + index * 0.05)) * [0.69, 1, 0.61][j]
    }
  }
}
function arm(body, side, skin, nail) {
  const group = joint(body, side > 0 ? 'Left arm' : 'Right arm')
  group.scale.set(side / 244, 1 / 244, 1 / 244)
  const elbow = joint(group, 'Elbow', 480, -965, 175)
  surface(
    elbow,
    'Forearm',
    [
      [-42, 80, 83],
      [0, 96, 99],
      [138, 94, 94],
      [280, 75, 74],
      [393, 60, 54],
      [456, 57, 44],
      [468, 57, 43],
      [492, 44, 38],
      [505, 12, 12],
    ],
    skin,
  )
  const wrist = joint(group, 'Wrist')
  surface(
    wrist,
    'Palm',
    [
      [-56, 10, 12],
      [-30, 48, 37],
      [-8, 57, 43],
      [15, 58, 43, 0, 0, 0.93],
      [55, 73, 49, -6, -5],
      [100, 82, 46, -4, -7],
      [143, 83, 39, 0, -3],
      [167, 77, 31, -3, 0, 0.96],
      [183, 53, 23, -11],
      [190, 2, 1, -14],
    ],
    skin,
  )
  const digits = [
    digit(wrist, 0, 117, 24, -55, 79, -11, skin, nail),
    digit(wrist, 1, 142, 21, -55, 162, 0, skin, nail),
    digit(wrist, 2, 153, 21, -16, 171, 0, skin, nail),
    digit(wrist, 3, 140, 20, 23, 164, -1, skin, nail),
    digit(wrist, 4, 108, 17, 59, 149, -6, skin, nail),
  ]
  return (s, t) => {
    const drive = s.motion?.gesture ?? 0
    const lift = 0.5 + 0.5 * Math.sin(t * 1.7 + side)
    const amount = ease((Math.max(0, side * drive) + (0.33 + 0.27 * lift) * Math.max(0, -side * drive)) / 0.4)
    const aim = new T.Vector3(
      -96 - 50 * amount,
      12 + amount * (252 + 68 * lift),
      414 - amount * 131,
    ).normalize()
    elbow.quaternion.setFromUnitVectors(Y, aim)
    wrist.position.copy(elbow.position).addScaledVector(aim, 471)
    wrist.rotation.set(0.38 - 0.34 * amount, 0.36 + 0.43 * lift, 0.47 + 0.29 * lift, 'ZXY')
    for (const bend of digits) bend(0.32 + 0.38 * amount + 0.18 * lift)
    group.visible = !!s.hands
  }
}
export function handRig(body) {
  const skin = new T.MeshStandardMaterial({ color: 0xcf9273, vertexColors: true, roughness: 0.76 })
  const nail = new T.MeshStandardMaterial({ color: 0xc98a7c, roughness: 0.55 })
  // The portrait is lit mostly by its photography. Match the incident light
  // on the untextured hand surfaces without changing the face materials.
  for (const m of [skin, nail])
    m.onBeforeCompile = (shader) => {
      shader.vertexShader =
        'varying vec3 handPosition;\n' +
        shader.vertexShader.replace(
          '#include <begin_vertex>',
          '#include <begin_vertex>\n handPosition=position;',
        )
      shader.fragmentShader =
        'varying vec3 handPosition;\n' +
        shader.fragmentShader.replace(
          '#include <opaque_fragment>',
          `
      float key=dot(normal,normalize(vec3(-0.48,0.65,0.59)));
      float grain=fract(sin(dot(floor(handPosition*1.4),vec3(127.1,311.7,74.7)))*43758.5453)-0.5;
      float form=0.28+0.71*smoothstep(-0.46,0.92,key)+0.19*normal.z;
      outgoingLight*=form+grain*0.15;
      outgoingLight.r+=0.04*(1.0-normal.z);
      #include <opaque_fragment>`,
        )
    }
  const sides = [arm(body, -1, skin, nail), arm(body, 1, skin, nail)]
  return (s, t) => {
    for (const apply of sides) apply(s, t)
  }
}
