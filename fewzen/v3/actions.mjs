const $ = (id) => document.getElementById(id)
async function post(path, data, signal) {
  const response = await fetch('/fewzen/' + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
    signal,
  })
  if (!response.ok) throw Error(await response.text())
  return response.json()
}
function confirmAction(result, signal) {
  const dialog = $('permission')
  $('operation').textContent = result.name
  $('arguments').textContent = JSON.stringify(result.args, null, 2)
  dialog.returnValue = ''
  return new Promise((resolve) => {
    const cancel = () => dialog.close('deny')
    const timeout = setTimeout(cancel, 55000)
    dialog.onclose = () => {
      signal.removeEventListener('abort', cancel)
      clearTimeout(timeout)
      $('arguments').textContent = ''
      resolve(dialog.returnValue === 'approve' && !signal.aborted)
    }
    signal.addEventListener('abort', cancel, { once: true })
    dialog.showModal()
  })
}

export async function connectTools(job) {
  const signal = job.abort.signal
  const { id, names, level } = await post('connect', { level: job.approvalLevel }, signal)
  job.journal?.log('discovery', { count: names.length, level })
  const output = $('activity')
  const catalogue = $('catalogue')
  $('toolCount').textContent = names.length + ' Fewzen tools'
  catalogue.textContent = names.join(' · ')
  output.textContent = 'Fewzen connected'
  const pending = new Map(),
    seen = new Set()
  let queue = Promise.resolve()
  signal.addEventListener(
    'abort',
    () => {
      post('close', { id }).catch(() => {})
      output.textContent = 'Fewzen disconnected'
    },
    { once: true },
  )
  async function call(item) {
    if (signal.aborted) return
    try {
      const params = JSON.parse(item.arguments)
      const name =
        item.name === 'fewzen_run' ? params.name : item.name === 'fewzen_find' ? 'Tool search' : item.name
      job.journal?.log('tool', {
        name,
        call: item.call_id,
        input: item.name === 'fewzen_run' ? JSON.parse(params.arguments_json) : params,
      })
      output.textContent = 'Checking ' + name
      let result = await post('invoke', { id, method: item.name, params }, signal)
      if (result.autoApproved) {
        job.journal?.log('approval', { name, call: item.call_id, approve: true, automatic: true, level })
      }
      if (result.approval) {
        const approve = await confirmAction(result, signal)
        job.journal?.log('approval', { name, call: item.call_id, approve, level })
        result = await post('decide', { id, approval: result.approval, approve }, signal)
      }
      job.journal?.log('result', {
        name,
        call: item.call_id,
        ok: result.ok !== false,
        result:
          item.name !== 'fewzen_find' ? result : { schema: result.tool?.name, count: result.names?.length },
      })
      output.textContent =
        name +
        (result.ok === false
          ? ' · declined or failed'
          : result.autoApproved
            ? ' · automatic action complete'
            : ' · complete')
      return result
    } catch {
      job.journal?.log('error', { call: item.call_id, message: 'Fewzen request failed' })
      output.textContent = 'Fewzen request failed'
      return { ok: false, error: 'No confirmed result. Check state before retrying.' }
    }
  }
  function send(type, fields = {}) {
    if (!signal.aborted && job.dc.readyState === 'open')
      job.dc.send(JSON.stringify({ type, event_id: crypto.randomUUID(), ...fields }))
  }
  async function run(items) {
    for (const item of items) {
      const result = await call(item)
      if (signal.aborted) return
      send(job.live ? 'response.item.create' : 'conversation.item.create', {
        item: { type: 'function_call_output', call_id: item.call_id, output: JSON.stringify(result) },
      })
    }
    send('response.create')
  }
  return {
    id,
    event(envelope) {
      const e = job.live ? envelope.event : envelope
      if (!e) return
      // Forwarded Responses item events can omit response_id. One delegation
      // spans all sequential requests and continuations for that user task.
      const key = job.live ? envelope.delegation_id : (e.response_id ?? e.response?.id)
      if (e.type === 'response.output_item.done' && e.item?.type === 'function_call') {
        if (seen.has(e.item.call_id)) return
        seen.add(e.item.call_id)
        const list = pending.get(key) ?? []
        list.push(e.item)
        pending.set(key, list)
      }
      if (e.type === 'response.completed' || e.type === 'response.done') {
        const items = pending.get(key)
        pending.delete(key)
        if (!items?.length || (e.response.status && e.response.status !== 'completed')) return
        queue = queue
          .then(() => run(items))
          .catch(() => {
            output.textContent = 'Unable to return tool result'
          })
      }
    },
  }
}
