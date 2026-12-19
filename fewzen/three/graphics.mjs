// Module workers don't inherit the page's import map.
const inWorker = typeof WorkerGlobalScope !== 'undefined' && self instanceof WorkerGlobalScope
export const T = await (inWorker ? import('/three.module.js') : import('three'))

export function surfaceCanvas() {
  return inWorker ? new OffscreenCanvas(1, 1) : document.createElement('canvas')
}

export async function loadImage(url) {
  if (!inWorker) return new T.ImageLoader().loadAsync(url)
  const response = await fetch(url)
  if (!response.ok) throw Error('Missing image ' + url)
  return createImageBitmap(await response.blob())
}

export async function loadTexture(url) {
  if (!inWorker) return new T.TextureLoader().loadAsync(url)
  // Keep upright pixels for the portrait sampler and let WebGL flip on upload.
  const bitmap = await loadImage(url)
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height)
  canvas.getContext('2d').drawImage(bitmap, 0, 0)
  bitmap.close()
  return new T.CanvasTexture(canvas)
}
