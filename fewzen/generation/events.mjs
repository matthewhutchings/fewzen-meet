import { createHmac } from 'node:crypto'
import { check } from './options.mjs'

// The operator sets a single permitted recipient outside of job input.
export function validateHook(url) {
  if (url === undefined) return
  check(
    typeof url === 'string' &&
      url === process.env.FEWZEN_GENERATION_WEBHOOK &&
      process.env.FEWZEN_WEBHOOK_SECRET?.length >= 32,
    'Webhook is not configured for this URL',
  )
  check(
    URL.canParse(url) &&
      new URL(url).protocol === 'https:' &&
      !new URL(url).username &&
      !new URL(url).password,
    'Use an HTTPS webhook',
  )
}
export async function deliver(j, view, request = fetch) {
  const url = j.input.webhook
  validateHook(url)
  const body = JSON.stringify({ event: 'generation.' + j.status, generation: view })
  const signature = createHmac('sha256', process.env.FEWZEN_WEBHOOK_SECRET).update(body).digest('hex')
  const response = await request(url, {
    method: 'POST',
    body,
    headers: { 'Content-Type': 'application/json', 'X-Fewzen-Signature': 'sha256=' + signature },
    redirect: 'error',
    signal: AbortSignal.timeout(10000),
  })
  await response.body?.cancel()
  if (!response.ok) throw Error('Webhook failed')
}
