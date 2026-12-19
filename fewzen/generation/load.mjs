import { cpus, freemem, totalmem } from 'node:os'
import { execFile } from 'node:child_process'

export function canOverlap(stage, { freeGB, cpu, gpu }) {
  // Reserve headroom for the next voice model. Never run two face passes.
  if (freeGB < 5 || cpu == null || cpu >= 75 || gpu == null || gpu >= 70) return false
  return ['Editing', 'Creating preview', 'Packing files', 'Animating 3D', 'Fixed 3D'].includes(stage)
}

export function monitor() {
  const cpuTime = () =>
    cpus().reduce(
      ([idle, total], { times }) => [
        idle + times.idle,
        total + Object.values(times).reduce((a, b) => a + b, 0),
      ],
      [0, 0],
    )
  let last = cpuTime(),
    pending = false
  const data = { cpu: null, gpu: null, freeGB: 0, totalGB: Math.round(totalmem() / 2 ** 30) }
  function poll() {
    const next = cpuTime()
    if (next[1] > last[1]) data.cpu = Math.round(100 * (1 - (next[0] - last[0]) / (next[1] - last[1])))
    last = next
    data.freeGB = Math.round((freemem() / 2 ** 30) * 10) / 10
    if (process.platform !== 'darwin' || pending) return
    pending = true
    execFile(
      '/usr/sbin/ioreg',
      ['-r', '-c', 'AGXAccelerator', '-d', '1'],
      { timeout: 1800, maxBuffer: 4 << 20 },
      (err, s) => {
        pending = false
        const m = !err && s.match(/"Device Utilization %"\s*=\s*(\d+)/)
        data.gpu = m ? Number(m[1]) : null
      },
    )
  }
  poll()
  const id = setInterval(poll, 2000)
  id.unref()
  return { data, close: () => clearInterval(id) }
}
