import { createInterface } from 'node:readline'
import { discover, tools, instructions, approvalPrompt } from '../v3/fewzen.mjs'
let api
for await (const line of createInterface({ input: process.stdin })) {
  try {
    const { key, level, name, args, approval, approve } = JSON.parse(line)
    if (key) {
      api = await discover(key, fetch, level)
      const functions = tools.map(({ name, description, parameters }) => ({
        type: 'function',
        function: { name, description, parameters },
      }))
      console.log(
        JSON.stringify({
          tools: functions,
          rules: instructions + approvalPrompt(level) + ' Available names: ' + api.names.join(', '),
        }),
      )
    } else {
      const result = approval ? await api.decide(approval, approve) : await api.invoke(name, args)
      console.log(JSON.stringify(result))
    }
  } catch {
    console.log(
      JSON.stringify({ ok: false, error: 'Fewzen unavailable or invalid arguments. No confirmed result.' }),
    )
  }
}
