import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

export function speaker(local) {
  let worker, response, expire
  function finish(message) {
    if (message && response && !response.destroyed) response.write(JSON.stringify({ error: message }) + '\n')
    response?.end()
    response = null
    clearTimeout(expire)
    expire = setTimeout(close, 300000)
    expire.unref()
  }
  function close() {
    clearTimeout(expire)
    const old = worker
    worker = null
    if (old && !response && old.stdin.writable) old.stdin.end()
    else old?.kill()
    if (response) finish('Speech stopped')
  }
  function launch() {
    const child = spawn(
      join(local, 'matthew/ming/env/bin/python'),
      ['-u', fileURLToPath(new URL('../v3/ming_live.py', import.meta.url))],
      {
        stdio: ['pipe', 'pipe', 'inherit'],
        env: { HOME: process.env.HOME, PATH: process.env.PATH, HF_HUB_OFFLINE: '1' },
      },
    )
    worker = child
    const lost = () => {
      if (worker === child) {
        worker = null
        finish('Check the local Ming Tuned installation')
      }
    }
    child.on('error', lost)
    child.stdin.on('error', lost)
    child.on('exit', lost)
    createInterface({ input: child.stdout }).on('line', (line) => {
      if (worker !== child || !response) return
      let event
      try {
        event = JSON.parse(line)
      } catch {
        return
      }
      if (!response.destroyed) response.write(line + '\n')
      if (event.end || event.error) finish()
    })
  }
  return {
    close,
    warm() {
      if (response) return
      if (!worker) launch()
      clearTimeout(expire)
      expire = setTimeout(close, 300000)
      expire.unref()
    },
    async speak(req, res) {
      if (req.headers['content-type'] !== 'application/json') {
        res.writeHead(415)
        return res.end()
      }
      let data = ''
      for await (const part of req) {
        data += part.toString()
        if (data.length > 2048) {
          res.writeHead(413)
          return res.end()
        }
      }
      let text
      try {
        text = JSON.parse(data).text.trim()
      } catch {}
      if (!text || text.length > 210) {
        res.writeHead(422)
        return res.end()
      }
      if (response) {
        res.writeHead(409)
        return res.end()
      }
      res.writeHead(200, { 'Content-Type': 'application/x-ndjson' })
      res.flushHeaders()
      response = res
      // An interrupted local turn must release the synthesizer for the next reply.
      res.once('close', () => {
        if (response === res && !res.writableEnded) close()
      })
      clearTimeout(expire)
      expire = setTimeout(close, 60000)
      if (!worker) launch()
      worker.stdin.write(JSON.stringify({ text: text.replace(/\bFewzen\b/gi, 'Few-zen') }) + '\n')
    },
  }
}
