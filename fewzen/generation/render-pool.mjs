// One browser per queue. Keep the rig warm across jobs, then release GPU memory.
export function renderPool() {
  let session, idle
  let pending = Promise.resolve()
  async function close() {
    clearTimeout(idle)
    const old = session
    session = null
    await old?.close().catch(console.error)
  }
  async function work(folder, job, report, signal) {
    clearTimeout(idle)
    const { studio, render } = await import('../three/long.mjs')
    signal.throwIfAborted()
    session ??= await studio()
    const abort = () => void close()
    signal.addEventListener('abort', abort, { once: true })
    try {
      signal.throwIfAborted()
      const views = job.camera === 'both' ? [true, false] : [job.camera !== 'fixed']
      for (const [i, edited] of views.entries()) {
        await render(session.page, folder, {
          edited,
          cinematic: job.camera === 'cinematic',
          transparent: job.background === 'transparent',
          followCamera: job.followCamera,
          quality: job.quality,
          performance: job.performance,
          signal,
          report: ({ count, done, fps, eta }) => {
            const remaining = views.length - 1 - i
            report({
              stage: edited ? 'Animating 3D' : 'Fixed 3D',
              progress: 20 + Math.floor((72 * (i + done / count)) / views.length),
              etaSeconds: fps ? eta + Math.ceil((remaining * count) / fps) : undefined,
              renderFps: fps,
            })
          },
        })
      }
      idle = setTimeout(close, 300000)
      idle.unref()
    } catch (error) {
      await close()
      throw error
    } finally {
      signal.removeEventListener('abort', abort)
    }
  }
  return {
    run(...args) {
      const task = pending.then(() => work(...args))
      pending = task.catch(() => {})
      return task
    },
    close,
  }
}
