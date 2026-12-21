import { readFileSync } from 'node:fs'
import { parseEnv } from 'node:util'

export const rateLimit = 0.89
const gpu = { id: 'NVIDIA GeForce RTX 4090', count: 1, minCudaVersion: '12.6' }
const centers = ['EU-RO-1', 'EUR-IS-2', 'EUR-IS-1']
const noStock = 'No secure RTX 4090 available in Romania or Iceland. Check availability again later.'

// Only locally authored messages may cross from the launcher into Studio.
// RunPod validation errors can contain submitted values, including secrets.
export class ProviderError extends Error {}

function rejection(status, problem, creating) {
  const info = [problem?.code, problem?.title, problem?.detail, problem?.message, problem?.errors]
    .join(' ').replaceAll('_', ' ')
  let reason
  if (status === 401 || status === 403) reason = 'Check RunPod credentials and access to the secure pool.'
  else if (status === 402 || /insufficient (funds|balance|credits)/i.test(info)) reason = 'Check your RunPod balance.'
  else if (status === 429) reason = 'RunPod rate limit reached. Wait before checking again.'
  else if (status === 409) reason = 'Check existing pods and account limits before retrying.'
  else if (creating && status === 400 &&
    /no (longer any |available |matching |suitable )?(machines?|gpus?|instances?|capacity|resources?|hosts?)|no longer available|out of stock|insufficient capacity|could not (find|place)|not enough resources|unavailable for deployment/i.test(info))
    reason = noStock
  else if (status === 400 || status === 422) {
    const fields = ['gpu', 'minCudaVersion', 'dataCenterIds', 'stopAt', 'ports', 'image', 'disk', 'cmd',
      'entrypoint', 'startJupyter', 'startSsh', 'cloud'].filter(field => new RegExp('\\b' + field + '\\b', 'i').test(info))
    reason = fields.length ? 'Check request fields ' + fields.join(', ') + '.' : 'Check deployment settings and GPU availability.'
  } else reason = 'Check RunPod status and active pods before retrying.'
  return new ProviderError('RunPod ' + (creating ? 'launch' : 'check') + ' failed (HTTP ' + status + '). ' + reason)
}

export function provider() {
  let key
  try {
    key = parseEnv(readFileSync(new URL('../../.env', import.meta.url), 'utf8')).RUNPOD_API_KEY
  } catch {}
  if (!key) throw new ProviderError('RunPod credentials are missing on the Studio Mac.')
  return async (path, data, method = data ? 'POST' : 'GET') => {
    const creating = method === 'POST'
    try {
      const res = await fetch('https://api.runpod.io/v2/' + path, {
        method, redirect: 'error', signal: AbortSignal.timeout(path.startsWith('catalog/') ? 10000 : 45000),
        headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
        body: data ? JSON.stringify(data) : undefined,
      })
      if (res.status === 404 && method === 'GET' && path.startsWith('pods/')) return null
      if (!res.ok) throw rejection(res.status, await res.json().catch(() => null), creating)
      if (method !== 'DELETE') return await res.json()
    } catch (err) {
      if (err instanceof ProviderError) throw err
      throw new ProviderError(creating
        ? 'Launch response lost. Check RunPod for an existing pod before retrying.'
        : 'Could not confirm RunPod status. Check the connection and RunPod console.')
    }
  }
}

export async function placement(call) {
  const query = new URLSearchParams({ include: 'AVAILABILITY', product: 'POD', cloud: 'SECURE',
    count: gpu.count, minCudaVersion: gpu.minCudaVersion })
  const card = await call('catalog/gpus/' + encodeURIComponent(gpu.id) + '?' + query)
  const rate = card?.price?.secure
  if (!Number.isFinite(rate) || rate <= 0 || rate > rateLimit)
    throw new ProviderError('Cannot confirm a secure RTX 4090 at or below $' + rateLimit + '/hour.')
  const stocked = level => ['LOW', 'MEDIUM', 'HIGH'].includes(level)
  const dataCenterIds = centers.filter(id =>
    card.dataCenters?.some(dc => dc.id === id && stocked(dc.availability)))
  // An empty list tells RunPod to choose ANY region. Never submit it.
  if (!stocked(card.availability) || !dataCenterIds.length) throw new ProviderError(noStock)
  return { rate, config: { cloud: 'SECURE', gpu, dataCenterIds } }
}

export async function checkCapacity(connect = provider) {
  try {
    const { rate, config } = await placement(connect())
    return { available: true, rate, dataCenterIds: config.dataCenterIds,
      detail: 'Secure RTX 4090 available at $' + rate + '/hour. No GPU reserved.' }
  } catch (err) {
    return { available: false, detail: err instanceof ProviderError ? err.message : 'Unable to verify RunPod availability.' }
  }
}
