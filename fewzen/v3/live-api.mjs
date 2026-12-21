import { randomUUID } from 'node:crypto'
import { check, keys } from '../generation/options.mjs'

async function body(req) {
  check(req.headers['content-type']?.split(';')[0] === 'application/json', 'Send JSON', 415)
  let raw = ''
  req.setEncoding('utf8')
  for await (const chunk of req) {
    raw += chunk
    check(raw.length <= 16384, 'Request too large', 413)
  }
  try { return JSON.parse(raw) }
  catch { check(false, 'Invalid JSON', 400) }
}

// Only the local browser can attach a microphone or post captions. API callers
// reserve, inspect and end sessions. No credentials or audio in the registry.
export function liveAPI(cloud, enabled, now = Date.now) {
  const sessions = new Map()
  function prune() {
    for (const [id, s] of sessions) {
      if (!s.ended && (s.stopAt <= now() || (s.joined && now() - s.seen > 30000))) s.ended = now()
      if (s.ended && now() - s.ended >= 1800000) sessions.delete(id)
    }
  }
  const timer = setInterval(prune, 15000)
  timer.unref()
  const view = s => ({ id: s.id, worker: s.worker, voice: 'ming-tuned', stopAt: s.stopAt,
    status: s.ended ? 'ended' : s.connected ? 'connected' : 'waiting', transcript: s.share })
  return async (req, res, path, host) => {
    if (!path.startsWith('/v1/live/') && !path.startsWith('/live/client/')) return false
    const send = (value, status = 200) => {
      res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
      res.end(JSON.stringify(value))
      return true
    }
    try {
      prune()
      const post = req.method === 'POST', get = req.method === 'GET'
      const local = req.headers.origin === 'http://' + host
      if (path.startsWith('/live/client/')) check(local && post, 'Local browser only', 403)
      if (get && path === '/v1/live/status')
        return send({ enabled: await enabled(), voice: 'ming-tuned', cloud: cloud.status(),
          busy: [...sessions.values()].some(s => !s.ended) })
      const data = post ? await body(req) : null
      if (post && path === '/v1/live/enable') {
        keys(data, ['minutes'])
        check(req.url === path && data.minutes === 30, 'Send {"minutes":30} for paid live speech')
        return send(cloud.start(), 202)
      }
      if (post && path === '/v1/live/sessions') {
        keys(data, ['worker'])
        check(['local', 'runpod'].includes(data.worker), 'Choose local or runpod')
        check(await enabled(), 'Conversation provider unavailable', 503)
        const gpu = cloud.status()
        const useGPU = data.worker === 'runpod'
        check(!useGPU || (gpu.status === 'online' && gpu.stopAt > now() + 10000), 'Live GPU is not ready', 409)
        check(![...sessions.values()].some(s => !s.ended), 'Live session already reserved', 409)
        check(sessions.size < 100, 'Too many recent sessions', 429)
        const s = { id: randomUUID(), worker: data.worker, share: false, captions: [],
          stopAt: Math.min(now() + 1800000, useGPU ? gpu.stopAt : Infinity) }
        sessions.set(s.id, s)
        return send({ ...view(s), joinUrl: 'http://' + host + '/live#' + s.id }, 201)
      }
      const match = path.match(/^\/(v1\/live\/sessions|live\/client)\/([0-9a-f-]{36})(?:\/(\w+))?$/)
      const s = match && sessions.get(match[2])
      check(s, 'Unknown live session', 404)
      const action = match[3]
      if (match[1] === 'v1/live/sessions') {
        if (get && !action) return send(view(s))
        if (get && action === 'transcript') {
          check(s.share, 'The caller has not enabled transcript sharing', 403)
          return send({ ...view(s), captions: s.captions })
        }
        if (post && action === 'end') {
          keys(data, [])
          s.ended ??= now()
          return send(view(s))
        }
        return send({ error: 'Unknown operation' }, 404)
      }
      if (action === 'info') return send(view(s))
      check(!s.ended, 'Session ended', 410)
      if (action === 'join') {
        if (s.worker === 'runpod') check(cloud.status().status === 'online', 'Live GPU unavailable', 503)
        keys(data, ['share'])
        check(typeof data.share === 'boolean', 'Choose whether to share captions')
        check(!s.joined, 'Already connected', 409)
        s.share = data.share
        s.joined = true
      } else {
        check(s.joined, 'Start the session first', 409)
        if (action === 'speak') {
          check(s.worker === 'runpod' && typeof data.text === 'string' &&
            data.text.trim() && data.text.length <= 210, 'Expected a short RunPod reply')
          await cloud.speak(data.text, res)
          return true
        } else if (action === 'pulse' || action === 'end') {
          if (action === 'end') s.ended = now()
          if (data.ready === true) s.connected = true
          if (s.share && data.captions) {
            check(Array.isArray(data.captions) && data.captions.length <= 100, 'Invalid captions')
            for (const { speaker, text } of data.captions) {
              check(['Matthew', 'You'].includes(speaker) && typeof text === 'string' && text.length <= 2048, 'Invalid caption')
              if (s.captions.length < 2000) s.captions.push({ speaker, text, at: now() })
            }
          }
        } else return send({ error: 'Unknown operation' }, 404)
      }
      if (!s.ended && s.worker === 'runpod') {
        check(cloud.status().status === 'online', 'Live GPU unavailable', 503)
        cloud.touch()
      }
      s.seen = now()
      return send(view(s))
    } catch (err) {
      if (res.headersSent) { res.destroy(); return true }
      return send({ error: err.status ? err.message : 'Live service unavailable' }, err.status ?? 503)
    }
  }
}
