import { voicePool } from './voice-pool.mjs'
import { monitor, canOverlap } from './load.mjs'
import { renderPool } from './render-pool.mjs'
import { validateHook, deliver } from './events.mjs'
import { DatabaseSync } from 'node:sqlite'
import { randomUUID, createHash } from 'node:crypto'
import { fork } from 'node:child_process'
import { join } from 'node:path'
import { rmSync, mkdirSync, readFileSync, writeFileSync, openSync, closeSync, existsSync } from 'node:fs'
import { resolveJob, check } from './options.mjs'

const rank = { high: 0, normal: 1, low: 2 }
const order = (a, b) => rank[a.job.priority] - rank[b.job.priority] || a.order - b.order
export function queue(root, { startWorker = fork, load = monitor() } = {}) {
  const pool = renderPool()
  const voice = voicePool()
  const active = new Map()
  const completed = new Map()
  const db = new DatabaseSync(join(root, 'queue.db'))
  db.exec(`PRAGMA journal_mode=WAL;
 CREATE TABLE IF NOT EXISTS jobs(id TEXT PRIMARY KEY, data TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS requests(key TEXT PRIMARY KEY, hash TEXT, ids TEXT);
 CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY, value TEXT);`)
  const jobs = new Map(
    db
      .prepare('SELECT * FROM jobs ORDER BY rowid')
      .all()
      .map((row) => [row.id, JSON.parse(row.data)]),
  )
  const put = db.prepare('INSERT INTO jobs VALUES(?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data')
  const save = (j) => put.run(j.id, JSON.stringify(j))
  let paused = db.prepare("SELECT value FROM settings WHERE key='paused'").get()?.value === 'yes'
  let onClose = () => {}
  let stopping = false,
    notifying = false
  const dir = (id) => join(root, 'jobs', id)
  function get(id) {
    const j = jobs.get(id)
    check(j, 'Unknown job', 404)
    return j
  }
  for (const j of jobs.values()) {
    if (j.status === 'running' || j.status === 'cancelling') {
      j.status = j.status === 'running' ? 'queued' : 'cancelled'
      j.stage = 'Interrupted'
      j.progress = 0
      save(j)
    }
  }
  function waiting() {
    return [...jobs.values()].filter((j) => j.status === 'queued' && j.job.at <= Date.now()).sort(order)
  }
  function view(j, list = waiting()) {
    const { id, status, stage, progress, created, started, finished, error, attempts } = j
    const { script, mode, priority, preset, reference, at } = j.job
    const files = Object.fromEntries(
      Object.entries(j.result?.files ?? {}).map(([k, v]) => [k, '/v1/files/' + id + '/' + v]),
    )
    return {
      id,
      engine: script.engine,
      speech: j.job.speech ?? { generator: 'classic' },
      quality: j.job.quality,
      camera: j.job.camera,
      timings: j.timings,
      reuse: j.reuse,
      webhookStatus: j.delivery?.status,
      title: j.title ?? script.title,
      status,
      stage,
      progress,
      etaSeconds:
        status === 'running' && j.etaAt ? Math.max(0, Math.ceil((j.etaAt - Date.now()) / 1000)) : undefined,
      renderFps: status === 'running' ? j.renderFps : undefined,
      created,
      started,
      finished,
      attempts,
      error,
      priority,
      preset,
      mode,
      reference,
      scheduledAt: at || undefined,
      position: list.indexOf(j) + 1 || undefined,
      duration: j.result?.duration,
      files,
    }
  }
  function submit(items, key, parent) {
    check(Array.isArray(items) && items.length && items.length <= 50, 'Use 1–50 jobs')
    const hash = createHash('sha256')
      .update(JSON.stringify([parent?.id, items]))
      .digest('hex')
    if (key !== undefined) {
      check(/^[\w.-]{1,128}$/.test(key), 'Invalid Idempotency-Key')
      const previous = db.prepare('SELECT * FROM requests WHERE key=?').get(key)
      if (previous) {
        check(previous.hash === hash, 'Key already used for different input', 409)
        return JSON.parse(previous.ids).map(get)
      }
    }
    const batch = items.map((input, i) => {
      const job = resolveJob(input)
      if (parent?.status === 'completed' && !job.brief && parent.result.files.timing) {
        const { portrait, engine, mouth, title, source, ...audio } = job.script
        const original = parent.job.script
        if (
          JSON.stringify(job.speech) === JSON.stringify(parent.job.speech ?? { generator: 'classic' }) &&
          job.mastering === (parent.job.mastering ?? 'standard') &&
          Object.entries(audio).every(
            ([key, value]) => JSON.stringify(original[key]) === JSON.stringify(value),
          )
        ) {
          job.reuseAudio = parent.id
          if (
            parent.job.mode === 'video' &&
            portrait === original.portrait &&
            engine === original.engine &&
            mouth === original.mouth &&
            (job.encoder ?? 'software') === (parent.job.encoder ?? 'software') &&
            (parent.job.camera === 'both' || job.camera === parent.job.camera) &&
            (engine !== '3d' ||
              (job.quality === parent.job.quality &&
                job.camera === parent.job.camera &&
                job.followCamera === parent.job.followCamera &&
                job.background === parent.job.background &&
                JSON.stringify(job.performance) === JSON.stringify(parent.job.performance))) &&
            job.room === parent.job.room
          )
            job.reuseVideo = parent.id
        }
      }
      validateHook(input.webhook)
      check(!job.room || existsSync(join(root, 'assets', job.room + '.jpg')), 'Room was not uploaded')
      return {
        id: 'gen_' + randomUUID(),
        input,
        job,
        status: 'queued',
        stage: 'Waiting',
        progress: 0,
        created: Date.now(),
        order: jobs.size + i,
        attempts: 0,
      }
    })
    db.exec('BEGIN IMMEDIATE')
    try {
      for (const j of batch) save(j)
      if (key)
        db.prepare('INSERT INTO requests VALUES(?,?,?)').run(
          key,
          hash,
          JSON.stringify(batch.map((j) => j.id)),
        )
      db.exec('COMMIT')
    } catch (e) {
      db.exec('ROLLBACK')
      throw e
    }
    for (const j of batch) jobs.set(j.id, j)
    return batch
  }
  function kill(child, signal) {
    if (!child.pid) return
    try {
      process.kill(-child.pid, signal)
    } catch (e) {
      if (e.code !== 'ESRCH') throw e
    }
  }
  function notify(j) {
    if (j.input.webhook) j.delivery = { status: 'pending', attempts: 0, at: Date.now() }
  }
  async function sendPending() {
    if (notifying || stopping) return
    const j = [...jobs.values()].find(
      (j) => j.delivery?.status === 'pending' && j.delivery.at <= Date.now(),
    )
    if (!j) return
    notifying = true
    const delivery = j.delivery
    delivery.attempts++
    try {
      await deliver(j, view(j))
      delivery.status = 'sent'
    } catch {
      if (delivery.attempts >= 4) delivery.status = 'failed'
      else delivery.at = Date.now() + 1000 * 5 ** delivery.attempts
    } finally {
      notifying = false
      if (!stopping) save(j)
    }
  }
  // Only exact repeats from this process can reuse the whole render.
  // Drafts, titles and changes to any visual or audio option invalidate this key.
  function cacheKey(job) {
    if (job.brief || job.mode === 'script') return null
    const { at, priority, reference, review, captions, audio, reuseAudio, reuseVideo, ...recipe } = job
    return createHash('sha256').update(JSON.stringify(recipe)).digest('hex')
  }
  function tick() {
    if (stopping || paused || active.size >= 2) return
    const first = active.keys().next().value
    if (first && (first.status !== 'running' || !canOverlap(first.stage, load.data))) return
    const j = waiting()[0]
    if (!j) return
    const folder = dir(j.id)
    const key = cacheKey(j.job)
    if (first && key && key === cacheKey(first.job)) return
    const cached = key && completed.get(key)
    const recipe = { ...j.job }
    if (cached) {
      recipe.reuseAudio = cached
      if (recipe.mode === 'video') recipe.reuseVideo = cached
    }
    let fd
    try {
      mkdirSync(folder, { recursive: true })
      writeFileSync(join(folder, 'job.json'), JSON.stringify(recipe))
      fd = openSync(join(folder, 'worker.log'), 'a')
      Object.assign(j, {
        status: 'running',
        stage: 'Starting',
        timings: {},
        reuse: undefined,
        started: Date.now(),
        attempts: j.attempts + 1,
        progress: 1,
        etaAt: undefined,
        renderFps: undefined,
      })
      save(j)
      const { PATH, HOME, TMPDIR, LANG, USER } = process.env
      const child = startWorker(new URL('./worker.mjs', import.meta.url), [folder], {
        stdio: ['ignore', fd, fd, 'ipc'],
        detached: true,
        execArgv: [],
        env: { PATH, HOME, TMPDIR, LANG, USER, FEWZEN_POOL: '1' },
      })
      const slot = { child }
      active.set(j, slot)
      const control = new AbortController()
      const report = ({ stage, progress, etaSeconds, renderFps, timing, reused }) => {
        if (active.get(j) !== slot || j.status !== 'running' || stopping) return
        if (timing) {
          Object.assign(j.timings, timing)
          if (reused) j.reuse = reused
          save(j)
          return
        }
        Object.assign(j, {
          stage,
          progress,
          renderFps,
          etaAt: etaSeconds ? Date.now() + 1000 * etaSeconds : undefined,
        })
        save(j)
      }
      child.on('message', (message) => {
        if (!message.render3d && !message.voice && !message.videoSlot) return report(message)
        if (stopping || j.status !== 'running') return
        const reply = (error) => {
          if (child.connected) child.send({ error }, () => {})
        }
        if (message.videoSlot) {
          if (active.keys().next().value === j) reply()
          else {
            slot.release = reply
            report({ stage: 'Waiting for renderer', progress: 19 })
          }
          return
        }
        const task = message.voice
          ? voice.run(folder, report, control.signal)
          : pool.run(folder, j.job, report, control.signal)
        task.then(
          () => reply(),
          (e) => reply(e.stack),
        )
      })
      child.on('error', (e) => console.error(e.message))
      child.on('close', (code) => {
        control.abort()
        active.delete(j)
        const next = active.values().next().value
        if (!stopping && next?.release) {
          next.release()
          delete next.release
        }
        for (const ext of ['part', 'bgr', 'npy']) {
          const { portrait, engine } = j.job.script
          try {
            rmSync(join(folder, '.' + portrait + '-' + engine + '.' + ext), { force: true })
          } catch (e) {
            console.error(e.message)
          }
        }
        j.finished = Date.now()
        if (j.status === 'cancelling') j.status = 'cancelled'
        else if (stopping && code !== 0) {
          j.status = 'queued'
          j.progress = 0
          delete j.finished
        } else {
          try {
            if (code !== 0) throw Error('Worker stopped')
            j.result = JSON.parse(readFileSync(join(folder, 'result.json')))
            j.title = JSON.parse(readFileSync(join(folder, 'script.json'))).title
            j.status = 'completed'
            if (key) completed.set(key, j.id)
            j.progress = 100
          } catch {
            j.status = 'failed'
            j.error = j.stage + ' failed. Check jobs/' + j.id + '/worker.log'
          }
        }
        j.stage = j.status
        if (j.status !== 'queued') notify(j)
        save(j)
        if (stopping) {
          if (active.size) return
          db.close()
          onClose()
        } else tick()
      })
    } catch (e) {
      j.status = 'failed'
      j.error = 'Cannot start worker'
      save(j)
      console.error(e.message)
    } finally {
      if (fd !== undefined) closeSync(fd)
    }
  }
  function action(j, op) {
    if (op === 'cancel') {
      check(['running', 'queued', 'paused'].includes(j.status), 'Cannot cancel this job', 409)
      if (j.status === 'running') {
        j.status = 'cancelling'
        kill(active.get(j).child, 'SIGTERM')
      } else {
        j.status = 'cancelled'
        j.finished = Date.now()
        notify(j)
      }
    } else if (op === 'pause') {
      check(j.status === 'queued', 'Pause a waiting job', 409)
      j.status = 'paused'
    } else if (op === 'promote') {
      check(j.status === 'queued', 'Promote a waiting job', 409)
      j.job.priority = 'high'
      j.order = Math.min(0, ...waiting().map((v) => v.order)) - 1
    } else {
      check(
        op === 'resume'
          ? j.status === 'paused'
          : op === 'retry' && ['failed', 'cancelled'].includes(j.status),
        'Invalid job transition',
        409,
      )
      j.status = 'queued'
      j.progress = 0
      delete j.finished
      delete j.error
      delete j.delivery
    }
    if (op !== 'promote') j.stage = j.status
    save(j)
    return view(j)
  }
  const timer = setInterval(() => {
    tick()
    void sendPending()
  }, 500)
  return {
    get,
    view,
    submit,
    dir,
    action,
    list() {
      const list = waiting()
      return {
        paused,
        running: active.size > 0,
        workers: active.size,
        resources: { ...load.data, voiceResident: voice.loaded() },
        waiting: list.length,
        jobs: [...jobs.values()].reverse().map((j) => view(j, list)),
      }
    },
    pause(value) {
      db.prepare("INSERT OR REPLACE INTO settings VALUES('paused',?)").run(value ? 'yes' : 'no')
      paused = value
      return { paused }
    },
    close(done = () => {}) {
      onClose = done
      stopping = true
      void pool.close()
      clearInterval(timer)
      load.close()
      voice.close()
      if (active.size) for (const { child } of active.values()) kill(child, 'SIGTERM')
      else {
        db.close()
        onClose()
      }
    },
  }
}
