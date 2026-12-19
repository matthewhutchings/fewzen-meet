// Split long beats into readable cues. Timings within a beat are estimated
// from text length. Keep the measured boundaries between spoken beats.
export function captionCues(rows) {
  return rows.flatMap(({ line, reply, end }) => {
    const words = line.trim().split(/\s+/u)
    const lines = []
    let text = ''
    for (const word of words) {
      if (text && text.length + word.length + 1 > 40) {
        lines.push(text)
        text = ''
      }
      text += (text ? ' ' : '') + word
    }
    if (text) lines.push(text)
    const groups = []
    for (let i = 0; i < lines.length; i += 2) groups.push(lines.slice(i, i + 2).join('\n'))
    const length = groups.reduce((n, s) => n + s.length, 0)
    let pos = 0
    return groups.map((line, i) => {
      const start = reply + ((end - reply) * pos) / length
      pos += line.length
      return {
        line,
        reply: start,
        end: i === groups.length - 1 ? end : reply + ((end - reply) * pos) / length,
      }
    })
  })
}
