// Everything else (including the microphone handshake, tools, archive and
// caption writes) is private to the live app on loopback.
const read = /^\/v1\/live\/(?:status|sessions\/[0-9a-f-]{36}(?:\/transcript)?)$/
const write = /^\/v1\/live\/(?:enable|sessions(?:\/[0-9a-f-]{36}\/end)?)$/
export const liveRoute = (method, url) =>
  (method === 'GET' && read.test(url)) || (method === 'POST' && write.test(url))
