import { disabledVideo, disabledMessage, checkVideo } from './video-policy.mjs'
import { voicePool } from './voice-pool.mjs'
import { monitor, canOverlap } from './load.mjs'
import { renderPool } from './render-pool.mjs'
import { validateHook, deliver } from './events.mjs'
import { DatabaseSync } from 'node:sqlite'
import { randomUUID, createHash } from 'node:crypto'
import { fork } from 'node:child_process'
import { join } from 'node:path'
import { rmSync, mkdirSync, readdirSync, readFileSync, writeFileSync, openSync, closeSync, existsSync } from 'node:fs'
import { resolveSubmission } from './routing.mjs'
import { check, keys, tuned, voiceMessage } from './options.mjs'
import { compileProduction, mediaAsset } from './production.mjs'

const rank = { high: 0, normal: 1, low: 2 }
const order = (a, b) => rank[a.job.priority] - rank[b.job.priority] || a.order - b.order
export function queue(root, { startWorker = fork, load = monitor(), cloud = null } = {}) {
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
  function permitted(j) {
    if (j.job.kind === 'production')
      return productionChildren(j).every(([, child]) => tuned(child?.job))
    return j.job.mode === 'script' || j.job.mode === 'image' || !!j.job.sceneVideo || tuned(j.job)
  }
  function currentRequest(id) {
    const j = get(id)
    check(permitted(j), voiceMessage + ' Use a new idempotency key.', 409)
    return j
  }
  for (const j of jobs.values()) {
    if (j.status === 'running' || j.status === 'cancelling') {
      j.status = j.status === 'running' ? 'queued' : 'cancelled'
      j.stage = 'Interrupted'
      j.progress = 0
      save(j)
    }
    if (j.status === 'queued' && (disabledVideo(j.job) || !permitted(j))) {
      j.status = 'paused'
      j.stage = disabledVideo(j.job) ? disabledMessage : voiceMessage
      save(j)
    }
  }
  function waiting() {
    return [...jobs.values()].filter((j) => j.status === 'queued' && j.job.at <= Date.now()).sort(order)
  }
  function view(j, list = waiting()) {
    const { id, status, stage, progress, created, started, finished, error, attempts } = j
    const { script, mode, priority, preset, reference, at } = j.job
    const silent = mode === 'image' || !!j.job.sceneVideo
    const files = Object.fromEntries(
      Object.entries(j.result?.files ?? {}).map(([k, v]) => [k, '/v1/files/' + id + '/' + v]),
    )
    return {
      id,
      worker: j.job.worker ?? 'local',
      voiceWorker: silent ? undefined : j.job.voiceWorker ?? j.job.worker ?? 'local',
      recordingFrom: j.job.recordingFrom,
      phase:
        j.job.voiceWorker === 'local' && ['running', 'queued', 'paused'].includes(j.status)
          ? !j.prepared
            ? 'voice'
            : j.rendered
              ? 'compose'
              : 'gpu'
          : undefined,
      canRun: permitted(j),
      canReuseRecording: tuned(j.job) && !!(j.result?.files?.audio && j.result?.files?.timing),
      profile: j.job.profile,
      zoom: j.job.zoom,
      engine: script.engine,
      image: j.job.image,
      sceneVideo: j.job.sceneVideo,
      speech: j.job.speech ?? (j.job.kind === 'production' || silent ? undefined : { generator: 'legacy' }),
      quality: j.job.quality,
      camera: j.job.camera,
      scene: j.job.scene,
      angles: j.job.angles,
      coverage: j.job.coverage,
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
      kind: j.job.kind === 'production' ? 'production' : undefined,
      segments:
        j.job.kind === 'production'
          ? j.job.manifest.sections.map((section) => {
              const child = section.jobId ? jobs.get(section.jobId) : undefined
              const state = j.sectionStates?.[section.id]
              const result = j.result?.sections?.find((item) => item.id === section.id)
              return {
                id: section.id,
                type: section.type,
                ...(section.jobId ? { jobId: section.jobId } : {}),
                status:
                  child?.status ??
                  result?.status ??
                  state?.status ??
                  (j.status === 'completed' ? 'completed' : j.status === 'failed' ? 'failed' : 'queued'),
                progress: child?.progress ?? result?.progress ?? state?.progress ?? 0,
                stage: child?.stage ?? state?.stage,
                duration: result?.duration ?? child?.result?.duration ?? section.duration,
                error: child?.error,
              }
            })
          : undefined,
      files,
    }
  }

  function requestHash(value) {
    return createHash('sha256').update(JSON.stringify(value)).digest('hex')
  }
  function priorRequest(key, hash) {
    if (key === undefined) return null
    check(/^[\w.-]{1,128}$/.test(key), 'Invalid Idempotency-Key')
    const previous = db.prepare('SELECT * FROM requests WHERE key=?').get(key)
    if (!previous) return null
    check(previous.hash === hash, 'Key already used for different input', 409)
    return JSON.parse(previous.ids).map(currentRequest)
  }
  function productionChildren(j) {
    return (j.job.manifest?.sections ?? [])
      .filter((section) => section.jobId)
      .map((section) => [section, jobs.get(section.jobId)])
  }
  function dependenciesReady(j) {
    return (
      j.job.kind !== 'production' || productionChildren(j).every(([, child]) => child?.status === 'completed')
    )
  }
  function syncProductions() {
    for (const parent of jobs.values()) {
      if (parent.job.kind !== 'production' || parent.status !== 'queued') continue
      const failed = productionChildren(parent).find(
        ([, child]) => !child || ['failed', 'cancelled', 'paused'].includes(child.status),
      )
      if (!failed) continue
      const [section, child] = failed
      parent.status = 'failed'
      parent.stage = 'Section failed'
      parent.error =
        'Section ' + section.id + (child?.error ? ': ' + child.error : ' was stopped before composition')
      parent.finished = Date.now()
      notify(parent)
      save(parent)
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
        return JSON.parse(previous.ids).map(currentRequest)
      }
    }
    const batch = items.map((input, i) => {
      const job = resolveSubmission(input, get)
      const source = (job.sceneVideo || job.image)?.referenceImage
      if (source) {
        if (source.startsWith('gen_')) {
          const prior = jobs.get(source)
          check(prior?.status === 'completed' &&
            (prior.result.files.image === 'portrait.png' || prior.result.files.still === 'portrait.png'),
            'Choose a completed Studio image or a video with a saved opening still')
          job.referenceFile = join('jobs', source, 'portrait.png')
        } else {
          const asset = mediaAsset(root, source)
          check(asset?.kind === 'image' && ['jpg', 'png', 'webp'].some(ext => asset.file === source + '.' + ext)
            && asset.width * asset.height <= 50000000, 'Upload a JPEG, PNG or WebP image up to 50 megapixels')
          job.referenceFile = join('assets', asset.file)
        }
        check(existsSync(join(root, job.referenceFile)), 'Reference image is unavailable')
      }
      if (
        !job.worker &&
        !parent?.job.worker &&
        parent?.status === 'completed' &&
        !job.brief &&
        parent.result.files.timing
      ) {
        const { portrait, engine, mouth, title, source, ...audio } = job.script
        const original = parent.job.script
        if (
          JSON.stringify(job.speech) === JSON.stringify(parent.job.speech) &&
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

  // A production is a parent record plus ordinary generation jobs for its
  // avatar sections. The parent runs once those clips exist.
  function submitProduction(input, key, previous = null) {
    check(input && typeof input === 'object' && !Array.isArray(input), 'Supply a production object')
    const hash = requestHash(input)
    const prior = priorRequest(key, hash)
    if (prior) return prior[0]
    validateHook(input.webhook)
    const compiled = compileProduction(input, { getAsset: (id) => mediaAsset(root, id) })
    const oldSections = new Map(
      (previous?.job?.manifest?.sections ?? []).map((section) => [section.id, section]),
    )
    const writes = []
    for (const section of compiled.sections) {
      if (section.type !== 'avatar') continue
      const existing = oldSections.get(section.id)
      let generation = section.generation
      if (existing?.jobId && tuned(jobs.get(existing.jobId)?.job) && existing.fingerprint === section.fingerprint) {
        section.jobId = existing.jobId
        continue
      }
      // A changed angle or overlay can reuse an earlier completed voice take.
      const oldJob = existing?.jobId ? jobs.get(existing.jobId) : null
      if (
        oldJob?.status === 'completed' &&
        tuned(oldJob.job) &&
        oldJob.result?.files?.audio &&
        JSON.stringify(existing.speech) === JSON.stringify(section.speech)
      ) {
        const { text: ignoredText, voice: ignoredVoice, ...visual } = generation
        generation = { ...visual, recordingFrom: oldJob.id }
      }
      writes.push({ section, generation })
    }
    const children = writes.length
      ? submit(
          writes.map((item) => item.generation),
          undefined,
        )
      : []
    for (const [index, item] of writes.entries()) item.section.jobId = children[index].id
    for (const section of compiled.sections) delete section.generation
    const parent = {
      id: 'prod_' + randomUUID(),
      input,
      job: {
        kind: 'production',
        script: { title: compiled.title, engine: 'production', voice: 'matthew', language: 'en' },
        mode: 'video',
        worker: 'local',
        priority: compiled.priority,
        at: 0,
        manifest: compiled,
      },
      status: 'queued',
      stage: children.length ? 'Waiting for sections' : 'Waiting for composition',
      progress: 0,
      created: Date.now(),
      order: jobs.size + children.length,
      attempts: 0,
      sectionStates: Object.fromEntries(
        compiled.sections
          .filter((section) => !section.jobId)
          .map((section) => [section.id, { status: 'queued', progress: 0 }]),
      ),
    }
    db.exec('BEGIN IMMEDIATE')
    try {
      save(parent)
      if (key) db.prepare('INSERT INTO requests VALUES(?,?,?)').run(key, hash, JSON.stringify([parent.id]))
      db.exec('COMMIT')
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
    jobs.set(parent.id, parent)
    notify(parent)
    return parent
  }

  function regenerateProduction(id, sectionId, changes, key) {
    const previous = get(id)
    check(previous.job.kind === 'production', 'Choose a production', 409)
    check(previous.status === 'completed', 'Wait for the production to finish before revising a section', 409)
    check(changes && typeof changes === 'object' && !Array.isArray(changes), 'Use a JSON object')
    const input = structuredClone(previous.input)
    const index = input.timeline.findIndex((section) => section.id === sectionId)
    check(index >= 0, 'Unknown section', 404)
    const old = input.timeline[index]
    keys(changes, ['duration', 'visual', 'speech', 'transitionIn', 'overlays'])
    check(
      !changes.visual || !changes.visual.type || changes.visual.type === old.visual.type,
      'Keep the section type',
    )
    input.timeline[index] = {
      ...old,
      ...changes,
      id: sectionId,
      visual: changes.visual ? { ...old.visual, ...changes.visual } : old.visual,
      ...(changes.speech ? { speech: { ...(old.speech ?? {}), ...changes.speech } } : {}),
    }
    if (old.speech === undefined && changes.speech === undefined) delete input.timeline[index].speech
    delete input.webhook
    return submitProduction(input, key, previous)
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
    const j = [...jobs.values()].find((j) => j.delivery?.status === 'pending' && j.delivery.at <= Date.now())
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
    if (job.kind === 'production' || job.brief || job.sceneVideo || ['script', 'image'].includes(job.mode)) return null
    const { at, priority, reference, review, captions, audio, reuseAudio, reuseVideo, ...recipe } = job
    return createHash('sha256').update(JSON.stringify(recipe)).digest('hex')
  }
  const prepare = (j) => j.job.voiceWorker === 'local' && !j.prepared
  const remote = (j) => j.job.worker === 'runpod' && !prepare(j) && !j.rendered
  const localJobs = () => [...active.keys()].filter((j) => !remote(j))
  const cloudRunning = () => [...active.keys()].some(remote)
  function tick() {
    if (stopping) return
    syncProductions()
    const candidates = waiting().filter(dependenciesReady)
    cloud?.touch(cloudRunning() || (!paused && candidates.some((j) => remote(j) && cloud.ready(j.job))))
    if (paused) return
    const locals = localJobs()
    const first = locals[0]
    const localReady =
      locals.length < 2 && (!first || (first.status === 'running' && canOverlap(first.stage, load.data)))
    const j = candidates.find((job) =>
      remote(job)
        ? !cloudRunning() && (cloud?.ready(job.job) || completed.has(cacheKey(job.job)))
        : localReady && (!first || (job.job.mode !== 'image' && !job.job.sceneVideo)),
    )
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
      if (prepare(j)) recipe.prepareOnly = true
      else if (remote(j) && recipe.voiceWorker === 'local') recipe.renderOnly = true
      mkdirSync(folder, { recursive: true })
      writeFileSync(join(folder, 'job.json'), JSON.stringify(recipe))
      fd = openSync(join(folder, 'worker.log'), 'a')
      Object.assign(j, {
        status: 'running',
        stage: 'Starting',
        timings: j.prepared ? j.timings : {},
        reuse: j.prepared ? j.reuse : undefined,
        started: j.prepared ? j.started : Date.now(),
        attempts: j.attempts + (j.prepared && !j.error ? 0 : 1),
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
      const report = ({ stage, progress, etaSeconds, renderFps, timing, reused, segment }) => {
        if (active.get(j) !== slot || j.status !== 'running' || stopping) return
        if (segment && j.sectionStates?.[segment.id]) {
          j.sectionStates[segment.id] = {
            status: segment.status ?? j.sectionStates[segment.id].status,
            progress: segment.progress ?? j.sectionStates[segment.id].progress,
          }
        }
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
          if (localJobs()[0] === j) reply()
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
        const next = active.get(localJobs()[0])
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
        // Cancellation stops the process group before the renderer can remove its temporary frames and photos.
        if (recipe.sceneVideo || recipe.mode === 'image') {
          try {
            for (const name of readdirSync(folder))
              if (/^\.(?:portrait|motion)-/.test(name))
                rmSync(join(folder, name), { recursive: true, force: true })
          } catch (e) {
            console.error(e.message)
          }
        }
        j.finished = Date.now()
        if (j.status === 'cancelling') j.status = 'cancelled'
        else if (code === 0 && recipe.renderOnly) {
          j.rendered = true
          j.status = 'queued'
          j.progress = 76
          delete j.finished
        } else if (code === 0 && recipe.prepareOnly) {
          j.prepared = true
          if (existsSync(join(folder, '.cloud-done')) && existsSync(join(folder, 'portrait.mp4')))
            j.rendered = true
          j.status = 'queued'
          j.progress = 16
          delete j.finished
        } else if (stopping && code !== 0) {
          j.status = 'queued'
          j.progress = 0
          delete j.finished
        } else {
          try {
            if (code !== 0) throw Error('Worker stopped')
            j.result = JSON.parse(readFileSync(join(folder, 'result.json')))
            try {
              j.title = JSON.parse(readFileSync(join(folder, 'script.json'))).title
            } catch {
              j.title ??= j.job.script.title
            }
            j.status = 'completed'
            if (key) completed.set(key, j.id)
            j.progress = 100
          } catch {
            j.status = 'failed'
            j.error = j.stage + ' failed. Check jobs/' + j.id + '/worker.log'
          }
        }
        j.stage =
          j.prepared && j.status === 'queued'
            ? j.rendered
              ? 'Waiting for composition'
              : 'Narration ready · Waiting for GPU'
            : j.status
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
    if (['retry', 'resume', 'promote'].includes(op)) {
      checkVideo(j.job)
      check(permitted(j), voiceMessage)
    }
    if (op === 'cancel') {
      check(['running', 'queued', 'paused'].includes(j.status), 'Cannot cancel this job', 409)
      if (j.job.kind === 'production')
        for (const [, child] of productionChildren(j))
          if (child && ['running', 'queued', 'paused'].includes(child.status)) action(child, 'cancel')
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
      if (op === 'retry') {
        if (j.job.kind === 'production')
          for (const [, child] of productionChildren(j))
            if (child && ['failed', 'cancelled'].includes(child.status)) action(child, 'retry')
        delete j.prepared
        delete j.rendered
      }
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
    syncProductions()
    tick()
    void sendPending()
  }, 500)
  return {
    get,
    cloudRunning,
    view,
    submit,
    submitProduction,
    regenerateProduction,
    dir,
    action,
    list() {
      const list = waiting()
      return {
        paused,
        cloud: cloud?.current() ?? { status: 'offline' },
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
      cloud?.close()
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
