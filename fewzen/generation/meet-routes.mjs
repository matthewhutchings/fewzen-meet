const read = /^\/v1\/meet\/(?:status|sessions\/[0-9a-f-]{36}(?:\/(?:transcript|audio|video))?)$/
const write = /^\/v1\/meet\/sessions(?:\/[0-9a-f-]{36}\/(?:say|nod|camera|mode|end))?$/
export const meetRoute = (method, url) =>
  (method === 'GET' && read.test(url)) || (method === 'POST' && write.test(url))
export const meetModes = ['silent', 'manual', 'wake']
export const meetCameras = ['business', 'studio', 'relaxed', 'orb']
