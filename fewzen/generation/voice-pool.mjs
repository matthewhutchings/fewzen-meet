import { spawn } from 'node:child_process'
import { appendFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'

export function voicePool() {
  let child, idle, current
  function close() {
    clearTimeout(idle)
    const old = child
    child = null
    if (old?.pid) {
      try {
        process.kill(-old.pid, 'SIGTERM')
      } catch (e) {
        if (e.code !== 'ESRCH') throw e
      }
    }
    current?.finish(Error('Voice worker stopped'))
  }
  function start() {
    const { PATH, HOME, TMPDIR, LANG, USER } = process.env
    const proc = spawn(resolve('.fewzen-avatar/matthew/ming/env/bin/python'), ['-u', 'fewzen/lab/queue_voice.py'], {
      detached: true,
      stdio: ['pipe', 'pipe', 'pipe', 'pipe'],
      env: { PATH, HOME, TMPDIR, LANG, USER },
    })
    child = proc
    function stopped() {
      if (child !== proc) return
      child = null
      current?.finish(Error('Voice process exited'))
    }
    proc.once('close', stopped)
    proc.once('error', stopped)
    proc.stdin.on('error', () => {
      if (child === proc) close()
    })
    for (const stream of [proc.stdout, proc.stderr]) {
      createInterface({ input: stream }).on('line', (line) => {
        if (child !== proc || !current) return
        try {
          appendFileSync(join(current.folder, 'worker.log'), line + '\n')
        } catch {
          close()
          return
        }
        const match = line.match(/line (\d+)\/(\d+)/)
        if (match)
          current.report({
            stage: 'Narrating',
            progress: Math.round(4 + (11 * Number(match[1])) / Number(match[2])),
          })
      })
    }
    createInterface({ input: proc.stdio[3] }).on('line', (line) => {
      if (child !== proc || !current) return
      if (line !== 'ok') return close()
      current.finish()
      idle = setTimeout(close, 300000)
      idle.unref()
    })
  }
  function run(folder, report, signal) {
    return new Promise((ok, fail) => {
      signal.throwIfAborted()
      if (current) throw Error('Voice worker already busy')
      clearTimeout(idle)
      if (!child) start()
      current = {
        folder,
        report,
        finish(error) {
          current = null
          signal.removeEventListener('abort', close)
          if (error) fail(error)
          else ok()
        },
      }
      signal.addEventListener('abort', close, { once: true })
      child.stdin.write(JSON.stringify(folder) + '\n')
    })
  }
  return { run, close, loaded: () => !!child }
}
