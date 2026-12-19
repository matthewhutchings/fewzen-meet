import { cameraPath } from './camera.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { timeline, browAccents, browPose } from './speech.mjs'
import { start } from './server.mjs'
import { readFile } from 'node:fs/promises'

test('phoneme clock follows relative end times and returns to rest in pauses', () => {
  const frame = timeline([
    {
      line: 'one',
      reply: 0.4,
      end: 1,
      phones: [
        ['a', 0.2],
        ['p', 0.4],
        ['u', 0.6],
      ],
    },
    { line: 'two', reply: 2, end: 2.4, phones: [['i', 0.4]] },
  ])
  assert.equal(frame(0).shape[0], 0)
  assert.ok(frame(0.475).shape[0] > 0.9)
  assert.ok(frame(0.675).shape[0] < 1e-6)
  assert.ok(frame(0.875).shape[1] > 0.99)
  assert.equal(frame(1.6).shape[0], 0)
  assert.equal(frame(2.175).line, 'two')
  assert.equal(frame(2.5).shape[0], 0)
})
test('local lab allows selected media, rejects external origins and arbitrary files', async (t) => {
  const server = await start(0)
  t.after(() => server.close())
  const url = 'http://127.0.0.1:' + server.address().port
  const r = await fetch(url + '/takes')
  assert.ok(r.ok)
  const details = await (await fetch(url + '/details')).json()
  const allowed = new Set(['rear', 'earA', 'earB', 'quiff', 'sweep', 'lids', 'skin'])
  for (const [key, path] of Object.entries(details)) {
    assert.ok(allowed.has(key))
    assert.equal(path, '/detail-' + key + '.png')
    const check = await fetch(url + path, { method: 'HEAD' })
    assert.equal(check.status, 200)
    assert.equal(check.headers.get('content-type'), 'image/png')
  }
  assert.equal((await fetch(url + '/detail-unlisted.png')).status, 404)
  assert.equal(
    (await fetch(url + '/mesh.json', { headers: { origin: 'https://example.org' } })).status,
    403,
  )
  assert.equal((await fetch(url + '/api.key')).status, 404)
  assert.equal((await fetch(url + '/speak/warm', { method: 'POST' })).status, 405)
  assert.equal((await fetch(url + '/speak', { method: 'POST' })).status, 405)
  assert.equal(
    (
      await fetch(url + '/speak', {
        method: 'POST',
        headers: { origin: url, 'Content-Type': 'application/json' },
        body: '{"text":""}',
      })
    ).status,
    422,
  )
})
test('fitted surface contains facial depth and the two expression references', async () => {
  const data = JSON.parse(
    await readFile(new URL('../../.fewzen-avatar/three-test/mesh.json', import.meta.url)),
  )
  assert.equal(data.points.length, 468)
  assert.ok(data.points[4][2] - data.points[234][2] > 140)
  assert.ok(data.speaking[14][1] > 30)
  assert.ok(data.smile[78][1] < -5)
  assert.ok(data.faces.flat().every((i) => i >= 0 && i < 468))
})

test('exported neck moves with the head while the shirt stays anchored', async (t) => {
  const b = await readFile(
    new URL('../../.fewzen-avatar/three-test/Matthew-3D.glb', import.meta.url),
  ).catch((e) => {
    if (e.code !== 'ENOENT') throw e
    return null
  })
  if (!b) return t.skip('Run the local benchmark to export the animated GLB first')
  const end = 20 + b.readUInt32LE(12)
  const gltf = JSON.parse(b.subarray(20, end))
  const node = gltf.nodes.findIndex((n) => n.name === 'Neck and shoulders')
  assert.ok(node >= 0)
  const mesh = gltf.meshes[gltf.nodes[node].mesh]
  const prim = mesh.primitives[0]
  assert.deepEqual(mesh.extras.targetNames, [
    'neckRight',
    'neckLeft',
    'neckNod',
    'neckTilt',
    'scmLeft',
    'scmRight',
    'platysma',
    'suprahyoid',
    'inhale',
    'shoulderShift',
  ])
  assert.ok(
    gltf.animations.some((a) =>
      a.channels.some(({ target }) => target.node === node && target.path === 'weights'),
    ),
  )
  function floats(id) {
    const a = gltf.accessors[id],
      v = gltf.bufferViews[a.bufferView]
    assert.equal(a.componentType, 5126)
    assert.equal(a.type, 'VEC3')
    assert.ok(!v.byteStride || v.byteStride === 12)
    return new Float32Array(
      b.buffer,
      b.byteOffset + end + 8 + (v.byteOffset || 0) + (a.byteOffset || 0),
      a.count * 3,
    )
  }
  const rest = floats(prim.attributes.POSITION)
  // The front of the crew neck dips below the rear. Row 108 is the shared
  // neckline in the 288 by 200 quad grid, regardless of its world height.
  assert.equal(rest.length, 289 * 201 * 3)
  const collarStart = 108 * 289 * 3
  for (const [index, target] of prim.targets.entries()) {
    const movesShirt = ['inhale', 'shoulderShift'].includes(mesh.extras.targetNames[index])
    let shoulderMovement = 0
    const delta = floats(target.POSITION)
    let movement = 0
    for (let i = 0; i < rest.length; i += 3) {
      const d = Math.hypot(delta[i], delta[i + 1], delta[i + 2])
      assert.ok(Number.isFinite(d))
      if (i >= collarStart) {
        if (!movesShirt) assert.ok(d < 1e-5)
        shoulderMovement = Math.max(shoulderMovement, d)
      }
      movement = Math.max(movement, d)
    }
    assert.ok(movement > 0.01)
    if (movesShirt) assert.ok(shoulderMovement > 0.01)
  }
})

test('short word gaps and stress markers carry a vowel through, but bilabials seal', () => {
  const line = (phones) => timeline([{ line: 'test', reply: 0, end: 0.55, expression: 'smile', phones }])
  const connected = line([
    ['a', 0.17],
    [' ', 0.2],
    ['ˈ', 0.23],
    ['i', 0.43],
  ])
  assert.ok(connected(0.175).shape[0] > 0.28)
  for (const stop of ['p', 'm', 'b']) {
    const at = line([
      ['a', 0.17],
      [stop, 0.23],
      ['a', 0.43],
    ])
    for (const t of [0.16, 0.175, 0.19]) {
      assert.equal(at(t).shape[0], 0)
      assert.equal(at(t).shape[5], 1)
      assert.ok(at(t).hinge > 0.05)
    }
  }
  assert.ok(line([['θ', 0.18]])(0.065).shape[4] > 0.85)
  assert.ok(line([['f', 0.18]])(0.065).shape[3] > 0.85)
})
test('live acoustic controls separate silence, rounded voicing and frication', async () => {
  const { analyse, liveShape } = await import('./speech.mjs')
  function probe(freq) {
    const pcm = Float32Array.from(
      { length: 4800 },
      (_, i) => 0.15 * Math.sin((2 * Math.PI * freq * i) / 24000),
    )
    return liveShape(analyse(pcm, 24000), 0.07)
  }
  const rest = probe(0),
    low = probe(210),
    high = probe(8000)
  assert.ok(rest.every((x) => x === 0))
  assert.ok(low[0] > high[0])
  assert.ok(low[1] > high[1])
  assert.ok(high[3] > low[3])
})

test('the speech export separates the teeth, jaw, tongue and lip contacts', async (t) => {
  const b = await readFile(
    new URL('../../.fewzen-avatar/three-test/Matthew-3D.glb', import.meta.url),
  ).catch((e) => {
    if (e.code !== 'ENOENT') throw e
    return null
  })
  if (!b) return t.skip('Run the local benchmark to export the animated GLB first')
  const model = JSON.parse(b.subarray(20, 20 + b.readUInt32LE(12)))
  const targets = (name) => {
    const node = model.nodes.findIndex((n) => n.name === name)
    assert.ok(node >= 0, name)
    const keys = model.meshes[model.nodes[node].mesh].extras?.targetNames ?? []
    const tracked = model.animations.some((a) =>
      a.channels.some(({ target }) => target.node === node && target.path === 'weights'),
    )
    assert.equal(tracked, keys.length > 0)
    return keys
  }
  assert.deepEqual(targets('Upper dental arch'), [])
  assert.deepEqual(targets('Lower dental arch'), ['hinge'])
  assert.deepEqual(targets('Tongue'), [
    'hinge',
    'tongueUp',
    'tongueForward',
    'tongueDorsum',
    'tongueGroove',
  ])
  const face = targets('Facial surface')
  for (const key of ['jawOpen', 'hinge', 'lipSeal', 'mouthBite', 'mouthPucker'])
    assert.ok(face.includes(key))
})

test('eyes achieve simultaneous contact and release more slowly than they close', async () => {
  const { blinkAt } = await import('./portrait.mjs')
  for (const t of [1.9, 5.16, 8.93, 10.98, 15.22]) {
    for (const i of [0, 1]) {
      assert.equal(blinkAt(t - 0.14, i), 0)
      assert.equal(blinkAt(t + 0.01, i), 1)
      assert.equal(blinkAt(t + 0.26, i), 0)
      assert.ok(blinkAt(t + 0.1, i) > blinkAt(t - 0.075, i))
    }
    assert.notEqual(blinkAt(t - 0.042, 0), blinkAt(t - 0.042, 1))
  }
  for (let n = 0; n < 3600; n++) {
    const t = n / 60
    assert.ok(Math.abs(blinkAt(t, 0) - blinkAt(t, 1)) < 0.12)
  }
})

async function exportedRig(file = 'Matthew-3D.glb') {
  const b = await readFile(new URL('../../.fewzen-avatar/three-test/' + file, import.meta.url)).catch(
    (e) => {
      if (e.code !== 'ENOENT') throw e
      return null
    },
  )
  if (!b) return null
  const end = 20 + b.readUInt32LE(12)
  const model = JSON.parse(b.subarray(20, end))
  const anim = model.animations[0]
  function floats(id, width = 1) {
    const a = model.accessors[id],
      v = model.bufferViews[a.bufferView]
    assert.equal(a.type, width === 1 ? 'SCALAR' : 'VEC' + width)
    assert.equal(a.componentType, 5126)
    return new Float32Array(
      b.buffer,
      b.byteOffset + end + 8 + (v.byteOffset || 0) + (a.byteOffset || 0),
      a.count * width,
    )
  }

  function textureSize(primitive) {
    const ref = model.materials[primitive.material].pbrMetallicRoughness.baseColorTexture
    const image = model.images[model.textures[ref.index].source]
    assert.equal(image.mimeType, 'image/png')
    const start = end + 8 + (model.bufferViews[image.bufferView].byteOffset || 0)
    return [b.readUInt32BE(start + 16), b.readUInt32BE(start + 20)]
  }
  return { model, anim, floats, textureSize }
}
test('macro face and eye charts are embedded with in-bounds texture coordinates', async (t) => {
  const rig = await exportedRig()
  const data = JSON.parse(
    await readFile(new URL('../../.fewzen-avatar/three-test/mesh.json', import.meta.url)),
  )
  if (!rig || !data.macro) return t.skip('Measure and export the face macro first')
  assert.equal(data.macro.length, 468)
  const { model, floats, textureSize } = rig
  for (const [name, size] of [
    ['Facial surface', [2304, 1464]],
    ['Cornea 0', [760, 140]],
    ['Cornea 1', [760, 140]],
  ]) {
    const primitive = model.meshes[model.nodes.find((n) => n.name === name).mesh].primitives[0]
    assert.deepEqual(textureSize(primitive), size)
    const coords = floats(primitive.attributes.TEXCOORD_0, 2)
    assert.ok(
      coords.every((x) => x >= 0 && x <= 1),
      name,
    )
  }
})

test('brow accents follow voiced emphasis across streaming boundaries and relax in silence', () => {
  const features = Array.from({ length: 300 }, (_, i) => ({
    level: 1,
    open: i % 145 < 24 ? 0.83 : 0,
    hiss: 0,
  }))
  const accents = browAccents(features)
  const partial = browAccents(features.slice(0, 149))
  assert.deepEqual(browAccents(features, partial, 149), accents)
  assert.equal(accents.length, 3)
  assert.ok(browPose(accents, 0.08).tilt > 0)
  assert.ok(browPose(accents, 1.53).tilt < 0)
  assert.equal(browPose(accents, 0.89).lift, 0)
  const at = timeline([{ reply: 0, end: 1.2, line: 'Ready?', phones: [['a', 0.9]] }])
  assert.ok(at(1.06).brows.question > 0.9)
  assert.equal(at(1.8).brows.question, 0)
})
test('rounded lips keep corner width and brow morphs leave eye margins in place', async (t) => {
  const rig = await exportedRig()
  if (!rig) return t.skip('Export the animated GLB first')
  const { model, floats } = rig
  const mesh = model.meshes[model.nodes.find((n) => n.name === 'Facial surface').mesh]
  const p = mesh.primitives[0]
  const target = (name) => floats(p.targets[mesh.extras.targetNames.indexOf(name)].POSITION, 3)
  const span = (pts) => pts[3 * 308] - pts[3 * 78]
  const width = span(floats(p.attributes.POSITION, 3))
  const ratio = 1 + span(target('mouthPucker')) / width
  assert.ok(ratio > 0.72 && ratio < 0.88)
  for (const key of ['browLeft', 'browRight', 'browInner', 'browKnit']) {
    const delta = target(key)
    assert.ok(delta.some((v) => Math.abs(v) > 0.01))
    for (const i of [33, 159, 145, 133, 362, 386, 374, 263]) assert.equal(delta[3 * i + 1], 0)
  }
})
test('exported eyelids and lashes share the same complete blink', async (t) => {
  const rig = await exportedRig()
  if (!rig) return t.skip('Export the animated GLB first')
  const { model, anim, floats } = rig
  for (let i = 0; i < 2; i++) {
    const margins = []
    const tracks = ['Upper lid ', 'Lower lid ', 'Lash fringe '].map((name) => {
      const node = model.nodes.findIndex((n) => n.name === name + i)
      const mesh = model.meshes[model.nodes[node].mesh]
      const keys = mesh.extras.targetNames
      const primitive = mesh.primitives[0]
      if (name === 'Lash fringe ') {
        // Individual tapered strands, with no transparent lash image.
        assert.equal(model.materials[primitive.material].pbrMetallicRoughness.baseColorTexture, undefined)
        assert.ok(model.accessors[primitive.attributes.POSITION].count >= 78 * 2)
      } else {
        // The last row is the moving edge of each lid. Test the actual
        // closed shape in the GLB, independently of the playback clock.
        const rest = floats(primitive.attributes.POSITION, 3)
        const delta = floats(primitive.targets[keys.indexOf('blink')].POSITION, 3)
        const row = 97 * 3
        margins.push(Array.from(rest.slice(-row), (x, k) => x + delta[rest.length - row + k]))
      }
      const channel = anim.channels.find((c) => c.target.node === node && c.target.path === 'weights')
      const sample = anim.samplers[channel.sampler]
      const times = floats(sample.input),
        weights = floats(sample.output)
      assert.ok(times[1] - times[0] < 0.017)
      return Array.from(times, (_, index) => weights[index * keys.length + keys.indexOf('blink')])
    })
    for (let k = 0; k < margins[0].length; k += 3) {
      assert.ok(Math.abs(margins[0][k] - margins[1][k]) < 0.0001)
      assert.ok(margins[0][k + 1] < margins[1][k + 1], 'closed lids must overlap')
    }
    assert.deepEqual(tracks[0], tracks[2])
    if (tracks[0].length > 120) assert.ok(tracks[0].some((x, k) => x > 0.998 && tracks[1][k] > 0.998))
  }
})

test('tongue gestures distinguish contact, groove, lift and retraction', async () => {
  const { articulation, liveTongue, analyse, liveShape } = await import('./speech.mjs')
  const at = (phone) =>
    timeline([
      {
        reply: 0,
        end: 0.44,
        phones: [
          [phone, 0.2],
          ['a', 0.36],
        ],
      },
    ])(0.075).tongue
  for (const p of ['θ', 'ð']) {
    assert.ok(at(p).forward > 0.95)
    assert.ok(at(p).lift < 0.05)
  }
  for (const p of ['l', 't', 'd', 'n']) {
    assert.equal(at(p).forward, 0)
    assert.ok(at(p).lift > 0.7)
  }
  assert.ok(at('s').groove > 0.8)
  assert.ok(at('k').dorsum > 0.8)
  assert.equal(at('ɑ').forward, 0)
  assert.deepEqual(articulation([0, 0, 0, 0, 1, 1], 1, 1, 1), { forward: 0, lift: 0, dorsum: 0, groove: 0 })
  const quiet = analyse(new Float32Array(4800), 24000)
  assert.ok(Object.values(liveTongue(quiet, 0.06, liveShape(quiet, 0.06))).every((x) => x === 0))
})

test('tongue tip clears the central upper incisors during the exported take', async (t) => {
  const b = await readFile(
    new URL('../../.fewzen-avatar/three-test/Matthew-3D.glb', import.meta.url),
  ).catch((e) => {
    if (e.code !== 'ENOENT') throw e
    return null
  })
  if (!b) return t.skip('Export the current animated GLB first')
  const end = 20 + b.readUInt32LE(12)
  const model = JSON.parse(b.subarray(20, end))
  const anim = model.animations[0]
  function data(id) {
    const a = model.accessors[id],
      v = model.bufferViews[a.bufferView]
    return new Float32Array(
      b.buffer,
      b.byteOffset + end + 8 + (v.byteOffset || 0) + (a.byteOffset || 0),
      a.count * (a.type === 'VEC3' ? 3 : 1),
    )
  }
  const node = model.nodes.findIndex((n) => n.name === 'Tongue')
  const mesh = model.meshes[model.nodes[node].mesh]
  const prim = mesh.primitives[0],
    rest = data(prim.attributes.POSITION)
  const targets = prim.targets.map((o) => data(o.POSITION))
  const track = anim.channels.find((c) => c.target.node === node && c.target.path === 'weights')
  const weights = data(anim.samplers[track.sampler].output)
  const teeth = data(
    model.meshes[model.nodes.find((n) => n.name === 'Upper dental arch').mesh].primitives[0].attributes
      .POSITION,
  )
  let edge = Infinity,
    front = -Infinity
  for (let i = 0; i < teeth.length; i += 3) {
    if (Math.abs(teeth[i] * 244 + 7) > 10) continue
    edge = Math.min(edge, teeth[i + 1])
    front = Math.max(front, teeth[i + 2])
  }
  assert.ok(Number.isFinite(edge) && Number.isFinite(front))
  let conflicts = 0
  for (let f = 0; f < weights.length; f += targets.length) {
    for (let i = 0; i < rest.length; i += 3) {
      if (Math.abs(rest[i] * 244 + 7) > 10) continue
      let y = rest[i + 1],
        z = rest[i + 2]
      for (let m = 0; m < targets.length; m++) {
        y += weights[f + m] * targets[m][i + 1]
        z += weights[f + m] * targets[m][i + 2]
      }
      if (z >= front && y > edge) conflicts++
    }
  }
  assert.equal(conflicts, 0)
})

test('muscle recruitment follows speech, blinks and the direction of a turn', async () => {
  const { faceMuscles: f, neckMuscles: n } = await import('./muscles.mjs')
  const rest = {
    shape: [0, 0, 0, 0, 0, 0],
    smile: 0,
    tongue: { lift: 0, dorsum: 0 },
    lids: [0, 0],
    yaw: 0,
    pitch: 0,
    roll: 0,
  }
  for (const fn of Object.values({ ...f, ...n })) assert.equal(fn(rest), 0)
  const right = { ...rest, yaw: 0.48 }
  assert.ok(n.scmLeft(right) > 0.7 && n.scmRight(right) === 0)
  assert.equal(n.scmLeft(right), n.scmRight({ ...rest, yaw: -0.48 }))
  assert.ok(f.orbicularisOculi({ ...rest, lids: [1, 1] }) > 0.5)
  assert.ok(f.zygomaticus({ ...rest, smile: 1 }) > 0.8)
  assert.ok(n.suprahyoid({ ...rest, tongue: { lift: 1, dorsum: 0 } }) > 0)
  assert.ok(f.masseter({ ...rest, hinge: 0.36 }) > 0)
  assert.ok(f.mentalis({ ...rest, shape: [0, 0, 0, 0, 0, 1] }) > 0.5)
})

test('exported muscle motion preserves eye and mouth openings', async (t) => {
  const rig = await exportedRig()
  if (!rig) return t.skip('Export the animated GLB first')
  const { model, anim, floats } = rig
  const { faceMuscles, neckMuscles } = await import('./muscles.mjs')
  const borders = [
    78, 191, 80, 81, 82, 13, 312, 311, 310, 415, 308, 95, 88, 178, 87, 14, 317, 402, 318, 324, 33, 159, 145,
    133, 362, 386, 374, 263,
  ]
  for (const [name, muscles] of [
    ['Facial surface', faceMuscles],
    ['Neck and shoulders', neckMuscles],
  ]) {
    const node = model.nodes.findIndex((n) => n.name === name)
    const mesh = model.meshes[model.nodes[node].mesh]
    const keys = mesh.extras.targetNames
    const channel = anim.channels.find((c) => c.target.node === node && c.target.path === 'weights')
    const weights = floats(anim.samplers[channel.sampler].output)
    for (const key of Object.keys(muscles)) {
      const index = keys.indexOf(key)
      assert.ok(index >= 0, key)
      const delta = floats(mesh.primitives[0].targets[index].POSITION, 3)
      assert.ok(delta.every(Number.isFinite))
      assert.ok(
        delta.some((x) => Math.abs(x) > 0.004),
        key,
      )
      if (name === 'Facial surface')
        for (const id of borders)
          for (let k = 0; k < 3; k++) assert.ok(Math.abs(delta[3 * id + k]) < 1e-6, key)
      for (let j = index; j < weights.length; j += keys.length)
        assert.ok(weights[j] >= 0 && weights[j] <= 1, key)
    }
  }
})

for (const [file, hq] of [
  ['Matthew-3D.glb', false],
  ['Matthew-cinematic.glb', true],
]) {
  test(file + ' contains tapered hair with animated roots and fixed scalp anchors', async (t) => {
    const rig = await exportedRig(file)
    if (!rig) return t.skip('Export ' + file + ' first')
    const { model, anim, floats } = rig
    const parts = model.nodes.filter((n) => n.extras?.strands)
    const totals = {}
    const track = (node) => {
      const c = anim.channels.find(
        (c) => c.target.node === model.nodes.indexOf(node) && c.target.path === 'weights',
      )
      return floats(anim.samplers[c.sampler].output)
    }
    const face = model.nodes.find((n) => n.name === 'Facial surface')
    const faceWeights = track(face),
      faceKeys = model.meshes[face.mesh].extras.targetNames
    for (const node of parts) {
      const part = node.name.replace(/ HQ$/, '')
      const n = node.extras.strands
      totals[part] = (totals[part] || 0) + n
      const mesh = model.meshes[node.mesh],
        prim = mesh.primitives[0]
      const xyz = floats(prim.attributes.POSITION, 3)
      assert.ok(xyz.every(Number.isFinite))
      const stride = xyz.length / n
      const width = (k) => Math.hypot(...[0, 1, 2].map((d) => xyz[k + d] - xyz[k + 3 + d]))
      assert.ok(stride >= 18 && stride % 9 === 0)
      for (let k = 0; k < xyz.length; k += stride) assert.ok(width(k + stride - 9) < 0.1 * width(k))
      if (part === 'Nape fibres') continue
      const keys = mesh.extras.targetNames,
        weights = track(node)
      if (part === 'Scalp fibres') {
        assert.deepEqual(keys, ['tipSway'])
        const sway = floats(prim.targets[0].POSITION, 3)
        assert.ok(sway.some((v) => v > 0.001))
        for (let k = 0; k < sway.length; k += stride) assert.equal(Math.abs(sway[k]), 0)
        continue
      }
      assert.ok(keys.includes(part === 'Eyebrows' ? 'browInner' : 'jawOpen'))
      for (const [i, key] of keys.entries()) {
        const j = faceKeys.indexOf(key)
        assert.ok(j >= 0)
        for (let f = 0; f * keys.length < weights.length; f++)
          assert.equal(weights[f * keys.length + i], faceWeights[f * faceKeys.length + j])
        const delta = floats(prim.targets[i].POSITION, 3)
        for (let k = 0; k < delta.length; k += stride)
          for (let d = 0; d < 3; d++) assert.equal(delta[k + d], delta[k + stride - 3 + d])
      }
    }
    assert.deepEqual(totals, {
      'Scalp fibres': hq ? 34000 : 8000,
      'Nape fibres': hq ? 6000 : 1000,
      Eyebrows: hq ? 1120 : 520,
      Beard: hq ? 9000 : 3400,
      Vellus: hq ? 5200 : 1400,
    })
  })
}

test('speech smiles ease out before the cheeks and do not latch across lines', () => {
  const line = {
    reply: 0,
    end: 2,
    expression: 'smile',
    line: 'One more.',
    phones: [
      ['a', 0.8],
      ['m', 1],
      ['a', 1.94],
    ],
  }
  const at = timeline([
    line,
    { reply: 2.1, end: 3.5, expression: 'neutral', line: 'Next.', phones: [['a', 1]] },
  ])
  const closure = at(0.88)
  assert.equal(closure.shape[5], 1)
  assert.ok(closure.smile < at(0.55).smile)
  assert.ok(closure.cheek > 0.4)
  assert.ok(at(2).smile < 0.25)
  assert.ok(at(2.25).smile < 0.04 && at(2.25).cheek > 0.1)
  assert.equal(at(2.25).line, 'Next.')
  assert.equal(at(2.72).cheek, 0)
  assert.deepEqual(at(0.88), closure)
  for (let k = 0; k <= 200; k++) assert.equal(at(k / 60).nod, 0)
})

test('a chin beat follows vocal emphasis, then returns to neutral', () => {
  const accents = [{ hop: 50, strength: 0.9 }]
  assert.ok(browPose(accents, 0.62).nod > browPose(accents, 0.5).nod)
  assert.ok(browPose(accents, 0.88).nod < 0)
  assert.equal(browPose(accents, 1.2).nod, 0)
})

import { planPerformance, windowPlan, perform, inflections, pitchHz } from './performance.mjs'
import { analyse as featuresFor } from './speech.mjs'

test('motion follows pitch and distinguishes silence from voiced accents', () => {
  const pcm = Float32Array.from({ length: 24000 }, (_, i) =>
    i < 4800 ? 0 : 0.12 * Math.sin((2 * Math.PI * 125 * i) / 24000),
  )
  assert.equal(pitchHz(pcm, 1200), 0)
  assert.ok(Math.abs(pitchHz(pcm, 12000) - 125) < 1)
  const beats = inflections(pcm, featuresFor(pcm, 24000), 0)
  assert.ok(beats.length > 0 && beats[0].at >= 0.16)
  const s = timeline([])(0),
    plan = planPerformance([], 1)
  assert.ok(perform(s, beats[0].at + 0.095, plan, beats).motion.nod > 0)
  assert.equal(perform(s, 0, plan, []).motion.nod, 0)
})

test('the same global time yields the same motion after a 30-second checkpoint', () => {
  const rows = [
    {
      reply: 27.4,
      end: 31.2,
      line: 'Ready?',
      phones: [
        ['a', 1],
        ['p', 2.6],
        ['i', 3.8],
      ],
    },
  ]
  const plan = planPerformance(rows, 60)
  const pcm = Float32Array.from(
    { length: 34 * 24000 },
    (_, i) => (i % 14400 > 2800 ? 0.14 : 0) * Math.sin((2 * Math.PI * 120 * i) / 24000),
  )
  const left = inflections(pcm, featuresFor(pcm, 24000), 0)
  const rightPcm = pcm.slice(28 * 24000)
  const right = inflections(rightPcm, featuresFor(rightPcm, 24000), 28)
  for (const t of [29.99, 30, 30.01, 30.35]) {
    const s = timeline(rows)(t)
    const a = perform(s, t, plan, left)
    const b = perform(s, t, windowPlan(plan, 30, 60), right)
    for (const key of ['tilt', 'yaw', 'lean', 'nod', 'breath', 'gx', 'gy'])
      assert.ok(Math.abs(a.motion[key] - b.motion[key]) < 1e-9, key)
    assert.deepEqual(a.motion.lids, b.motion.lids)
    assert.deepEqual(a.shape, s.shape)
  }
})
test('emotions move independent muscle controls and preserve lip closure', () => {
  const row = { reply: 0.3, end: 2, line: 'Great.', phones: [['p', 1.7]] }
  const s = timeline([row])(0.65)
  const pose = (emotion) => perform(s, 0.65, planPerformance([{ ...row, emotion }], 3), [])
  assert.ok(pose('concern').motion.knit > pose('amusement').motion.knit)
  assert.ok(pose('amusement').cheek > pose('concern').cheek)
  assert.equal(pose('amusement').shape[5], 1)
  assert.ok(pose('curiosity').motion.side !== 0)
  const plan = planPerformance([row], 3, { breathing: false, blink: 'off', gestures: 'off' })
  const { motion } = perform(s, 0.65, plan, [])
  assert.ok([motion.breath, motion.nod, motion.yaw, motion.tilt, ...motion.lids].every((v) => v === 0))
})
test('blink scheduling is deterministic, nonperiodic and biased towards pauses', () => {
  const rows = [{ line: 'Pause.', reply: 0.2, end: 2.4 }]
  const plan = planPerformance(rows, 80)
  assert.deepEqual(plan, planPerformance(rows, 80))
  assert.notDeepEqual(plan, planPerformance(rows, 80, { seed: 88 }))
  const peaks = plan.events.filter((e) => e.kind === 'blink')
  assert.ok(peaks.length > 10)
  assert.ok(peaks.some((e) => Math.abs(e.at - 2.61) < 0.01))
  for (const blink of peaks) {
    const { motion } = perform(timeline([])(0), blink.at + 0.015, plan, [])
    assert.deepEqual(motion.lids, [1, 1])
  }
})

test('cinematic tracking preserves framing and stays continuous at segment boundaries', () => {
  for (const t of [0, 8, 18, 30, 3600]) {
    const { turn, gazeX, gazeY, ...view } = cameraPath(t)
    assert.deepEqual(cameraPath(t, false), { ...view, turn: 0, gazeX: 0, gazeY: 0 })
    assert.ok(Math.abs(turn - cameraPath(t - 1 / 30).turn) < 0.15)
    assert.ok(Math.abs(view.azimuth - turn) < 3)
    assert.ok(Math.abs(gazeX) < 0.32 && Math.abs(gazeY) < 0.12)
  }
  assert.ok(cameraPath(8).turn > 10 && cameraPath(18).turn < -8)
})

test('HeadAudio PCM chunking preserves event timing', async () => {
  const { detector, loadVisemes } = await import('./visemes.mjs')
  const bin = await readFile(new URL('./headaudio/model-en-mixed.bin', import.meta.url))
  const model = await loadVisemes('data:application/octet-stream;base64,' + bin.toString('base64'))
  const a = detector(model),
    b = detector(model)
  const data = Float32Array.from(
    { length: 24000 },
    (_, i) => 0.15 * Math.sin(i * 0.07) + 0.04 * Math.sin(i * 0.91),
  )
  a.push(data)
  for (let i = 0; i < data.length; i += 1431) b.push(data.slice(i, i + 1431), i / 24000)
  assert.ok(a.events.length > 20)
  assert.deepEqual(a.events, b.events)
})
test('live articulation suppresses isolated seals and gives sustained TH clearance', async () => {
  const { speechMotion, neuralMotion } = await import('./visemes.mjs')
  const f = Array.from({ length: 50 }, () => ({ level: 1, open: 0.65, formant: 0.7, hiss: 0.24, round: 0 }))
  const events = (id) => Array.from({ length: 6 }, (_, i) => ({ id, t: 0.19 + 0.016 * i }))
  const sealed = speechMotion(f, 0.2, events(5))
  assert.equal(sealed.shape[0], 0)
  assert.equal(sealed.shape[5], 1)
  assert.equal(sealed.tongue.forward, 0)
  assert.equal(speechMotion(f, 0.2, [{ id: 5, t: 0.234 }]).shape[5], 0)
  assert.ok(speechMotion(f, 0.2, events(7)).tongue.forward > 0.45)
  assert.equal(
    neuralMotion({ ...sealed, hinge: 0.1 }, [[0.5, 0, 0, 0, 0, 0.3, 0.7, 0.5, 0.4]], 0).shape[0],
    0,
  )
})

test('measured speech pauses attract nearby blinks without overriding controls', () => {
  const row = { reply: 0, end: 10, line: 'One thought. Another thought.' }
  const first = (plan) => plan.events.find((e) => e.kind === 'blink')?.at
  const pause = first(planPerformance([row], 10)) + 0.25
  const rows = [{ ...row, pauses: [pause] }]
  assert.equal(first(planPerformance(rows, 10)), pause)
  assert.equal(first(planPerformance(rows, 10, { blink: 'off' })), undefined)
})

test('phrases match measured pauses and preserve mood overrides', async () => {
  const { phrases } = await import('./performance.mjs')
  const row = { line: 'Dr. Lee is glad. “What happened?” Why now?', reply: 2, end: 8, pauses: [2.5, 4.7] }
  const parts = phrases(row)
  assert.deepEqual(parts.map(x => x.reply), [2, 4.5, 6.7])
  assert.equal(parts.at(-1).end, 8)
  const lines = opts => planPerformance([row], 9, opts).events.filter(x => x.kind === 'line')
  assert.deepEqual(lines().map(x => x.emotion), ['friendly', 'curiosity', 'curiosity'])
  assert.ok(lines()[2].nextQuestion)
  assert.ok(lines({ emotion: 'empathy' }).every(x => x.emotion === 'empathy'))
})

test('local motion preserves speech and is continuous across render windows', () => {
  const track = { fps: 30, frames: Array.from({ length: 180 }, () => [0, 0.1, 0, 0.2, 0]) }
  const plan = planPerformance([], 40, {}, track)
  const s = timeline([])(0)
  const frame = p => perform(s, 30.6, p, [])
  assert.deepEqual(frame(plan), frame(windowPlan(plan, 30, 40)))
  assert.deepEqual(frame(plan).shape, s.shape)
  assert.ok(frame(plan).motion.yaw > frame(planPerformance([], 40)).motion.yaw)
  assert.deepEqual(planPerformance([], 40, { gestures: 'off' }, track), planPerformance([], 40, { gestures: 'off' }))
})

test('experimental hands animate both sides and reset for the next shot', async () => {
  const { Group } = await import('three')
  const { handRig } = await import('./hands.mjs')
  const body = new Group()
  const apply = handRig(body)
  assert.equal(body.children.length, 2)
  for (const gesture of [-1, 0, 1]) {
    apply({ hands: true, motion: { gesture } }, 2)
    body.updateMatrixWorld()
    body.traverse(obj => assert.ok(obj.matrixWorld.elements.every(Number.isFinite)))
    assert.ok(body.children.every(obj => obj.visible))
  }
  apply({}, 3)
  assert.ok(body.children.every(obj => !obj.visible))
})
