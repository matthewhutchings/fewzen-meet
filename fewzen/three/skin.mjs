import { surfaceCanvas } from './graphics.mjs'
// Transfer only local luminance variation. The original three-view atlas
// supplies the colour, shadows, and the location of every facial feature.
const smooth = (x) => {
  x = Math.min(1, Math.max(0, x))
  return x * x * (3 - 2 * x)
}
function surfaceDetail({ width: w, height: h, data }) {
  const values = new Float32Array(w * h)
  const stride = w + 1,
    sum = new Float64Array(stride * (h + 1))
  for (let y = 0; y < h; y++) {
    let total = 0
    for (let x = 0; x < w; x++) {
      const n = y * w + x,
        p = n * 4
      values[n] = data[p] * 0.3 + data[p + 1] * 0.6 + data[p + 2] * 0.1
      total += values[n]
      sum[(y + 1) * stride + x + 1] = total + sum[y * stride + x + 1]
    }
  }
  for (let y = 5; y < h - 5; y++) {
    for (let x = 5; x < w - 5; x++) {
      const n = y * w + x,
        k = (y - 5) * stride + x - 5
      const mean = (sum[k] + sum[k + 11 * stride + 11] - sum[k + 11] - sum[k + 11 * stride]) / 121
      values[n] = Math.min(25, Math.max(-32, values[n] - mean))
    }
  }
  return (x, y) => {
    if (x < 6 || x >= w - 7 || y < 6 || y >= h - 7) return 0
    const i = Math.floor(x),
      j = Math.floor(y),
      n = i + j * w
    const dx = x - i,
      dy = y - j
    const a = values[n] * (1 - dx) + values[n + 1] * dx,
      b = values[n + w] * (1 - dx) + values[n + w + 1] * dx
    return (a * (1 - dy) + b * dy) * smooth((h - y - 7) / 48) * smooth((Math.min(x, w - x) - 8) / 50)
  }
}
export function detailedSkin(base, macro, anchors, edges, coords, indices, uv, oval) {
  if (!macro || anchors?.length !== 468) return base
  const detail = surfaceDetail(macro)
  // Three texels per portrait pixel. Include the extended cheek UVs.
  const scale = 3,
    left = -130,
    top = 222,
    w = 768,
    h = 488
  const atlas = surfaceCanvas()
  atlas.width = w * scale
  atlas.height = h * scale
  const ctx = atlas.getContext('2d')
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(base, left + 312, top + 180, w, h, 0, 0, atlas.width, atlas.height)
  const pixels = ctx.getImageData(0, 0, atlas.width, atlas.height)
  const camera = anchors.concat(
    edges.map(([a, b]) => [(anchors[a][0] + anchors[b][0]) / 2, (anchors[a][1] + anchors[b][1]) / 2]),
  )
  // Fade towards the scalp and sideburns along the measured perimeter.
  const boundary = oval.map((i) => anchors[i])
  const fade = camera.map(([x, y]) => {
    let distance = Infinity
    for (const [i, [x0, y0]] of boundary.entries()) {
      const [x1, y1] = boundary[(i + 1) % boundary.length]
      const dx = x1 - x0,
        dy = y1 - y0
      const t = Math.max(0, Math.min(1, ((x - x0) * dx + (y - y0) * dy) / (dx * dx + dy * dy)))
      distance = Math.min(distance, Math.hypot(x - x0 - t * dx, y - y0 - t * dy))
    }
    return Math.min(1, distance / (y < 350 ? 155 : 78))
  })
  const vertices = coords.map(([u, y], i) => {
    uv.setXY(i, (u - left) / w, 1 - (y - top) / h)
    return [(u - left) * scale - 0.5, (y - top) * scale - 0.5, ...camera[i]]
  })
  const filled = new Uint8Array(atlas.width * atlas.height)
  for (let k = 0; k < indices.length; k += 3) {
    const [[ax, ay, sx, sy], [bx, by, tx, ty], [cx, cy, rx, ry]] = indices
      .slice(k, k + 3)
      .map((i) => vertices[i])
    const area = (by - cy) * (ax - cx) + (cx - bx) * (ay - cy)
    if (Math.abs(area) < 0.0001) continue
    const x0 = Math.max(0, Math.ceil(Math.min(ax, bx, cx))),
      x1 = Math.min(atlas.width - 1, Math.max(ax, bx, cx))
    for (
      let y = Math.max(0, Math.ceil(Math.min(ay, by, cy)));
      y <= Math.min(atlas.height - 1, Math.max(ay, by, cy));
      y++
    ) {
      for (let x = x0; x <= x1; x++) {
        const a = ((by - cy) * (x - cx) + (cx - bx) * (y - cy)) / area
        const b = ((cy - ay) * (x - cx) + (ax - cx) * (y - cy)) / area
        if (a < 0 || b < 0 || a + b > 1) continue
        const n = y * atlas.width + x
        if (filled[n]) continue
        filled[n] = 1
        const u = rx + a * (sx - rx) + b * (tx - rx),
          v = ry + a * (sy - ry) + b * (ty - ry)
        // Keep the moving lid borders, nostrils and lip seam free of
        // competing edges from the reference camera.
        const eye = Math.hypot((u - (u < 565 ? 341 : 806)) / 130, (v - (u < 565 ? 539 : 551)) / 45)
        const seam = Math.abs(v - 1069 + 0.00061 * (u - 556) ** 2)
        const mouth = Math.max(smooth((Math.abs(u - 556) - 195) / 38), smooth((seam - 7) / 19))
        const nose = Math.hypot((Math.abs(u - 553) - 81) / 42, (v - 870) / 23)
        const edge = a * fade[indices[k]] + b * fade[indices[k + 1]] + (1 - a - b) * fade[indices[k + 2]]
        const gain = smooth(edge) * smooth((eye - 0.8) / 0.58) * mouth * smooth((nose - 0.45) / 0.87)
        const delta = detail(u, v) * gain * (1.15 - 0.38 * smooth((v - 953) / 232))
        for (let c = 0; c < 3; c++) pixels.data[4 * n + c] += delta
      }
    }
  }
  ctx.putImageData(pixels, 0, 0)
  return atlas
}
