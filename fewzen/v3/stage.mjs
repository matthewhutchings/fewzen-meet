import { T, loadTexture } from './graphics.mjs'
import { portrait } from './portrait.mjs'

export async function build(canvas, progress) {
  const renderer = new T.WebGLRenderer({
    canvas,
    antialias: true,
    powerPreference: 'high-performance',
  })
  renderer.setSize(1920, 1080, false)
  const scene = new T.Scene()
  const camera = new T.OrthographicCamera(-3.83, 3.83, 2.155, -2.155, 0.01, 50)
  camera.position.set(0, -0.31, 8.96)
  camera.lookAt(0, -0.31, 0)
  progress('Loading textures')
  const [person, room] = await Promise.all([portrait(progress), loadTexture('/room.png')])
  progress('Preparing lighting')
  room.colorSpace = T.SRGBColorSpace
  scene.background = room
  scene.add(person.root, new T.HemisphereLight(0xfffafa, 0xfff6ef, 2.94))
  for (const [x, y, z, color, power] of [
    [-4, 5, 4, 0xfff6ec, 0.32],
    [3, 1, 2, 0xeaf2ff, 0.21],
    [2, 3, -4, 0xffedd5, 0.36],
  ]) {
    const light = new T.DirectionalLight(color, power)
    light.position.set(x, y, z)
    scene.add(light)
  }

  await renderer.compileAsync(scene, camera)
  return ({ state, time }) => {
    person.update(state, time)
    renderer.render(scene, camera)
  }
}

if (typeof document === 'undefined') {
  let render
  self.onmessage = async ({ data }) => {
    try {
      if (data.canvas) {
        render = await build(data.canvas, (progress) => self.postMessage({ progress }))
        self.postMessage({ ready: true })
      } else {
        render(data)
        self.postMessage({ frame: true })
      }
    } catch (err) {
      self.postMessage({ error: err.message })
    }
  }
  self.postMessage({ listening: true })
}
