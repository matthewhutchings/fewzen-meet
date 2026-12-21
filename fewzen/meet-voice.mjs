// The live Mac service owns the approved voice reference. No cloud fallback.
const origin = 'http://127.0.0.1:8794'
export async function mingAudio(text, signal, request = fetch) {
  const reply = await request(origin + '/speak', {
    method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ text }), redirect: 'error',
    signal: AbortSignal.any([signal, AbortSignal.timeout(65000)]),
  })
  if (!reply.ok) throw Error('Ming Tuned unavailable')
  const messages = (await reply.text()).trim().split('\n').map(line => JSON.parse(line))
  const last = messages.at(-1)
  const pcm = messages.filter(e => e.pcm).map(e => e.pcm)
  if (last?.generator !== 'ming-tuned' || !last.end || !pcm.length || messages.some(e => e.error))
    throw Error('Incomplete Ming Tuned response')
  return pcm
}
