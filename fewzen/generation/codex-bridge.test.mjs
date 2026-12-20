import test from 'node:test'
import assert from 'node:assert/strict'
import {
  convert,
  output,
  events,
  models,
  checkPass,
  runTurn,
  withGpu,
  completion,
  verifyAnswer,
  decodeQwen,
  nativeCall,
} from './codex-bridge.mjs'
const tools = [{ type: 'function', name: 'exec_command' }]
const model = 'qwen3-coder'
test('only a single structured command can request a declared tool', () => {
  const call = JSON.stringify({ command: 'pwd' })
  assert.throws(() => output(call, []))
  assert.throws(() => output('pwd', tools))
  assert.throws(() =>
    output(JSON.stringify({ command: 'pwd', sandbox_permissions: 'require_escalated' }), tools),
  )
  assert.throws(() => output(JSON.stringify({ command: 'pwd\0' }), tools))
  const item = output(call, tools)
  assert.equal(item.type, 'function_call')
  assert.deepEqual(JSON.parse(item.arguments), { cmd: 'pwd' })
  assert.equal(events({}, item).at(-1).response.output[0].call_id, item.call_id)
})
test('assistant and tool results survive an additional turn', () => {
  const input = [
    { role: 'user', content: 'check' },
    { type: 'reasoning', content: 'omitted' },
    { type: 'function_call', name: 'exec_command', arguments: JSON.stringify({ cmd: 'pwd' }) },
    { type: 'function_call_output', output: 'result from shell' },
  ]
  const { body } = convert({ model, tools, input })
  assert.match(body.messages[0].content, /<function=exec_command>/)
  assert.equal(body.messages.at(-2).content, nativeCall('pwd'))
  assert.match(body.messages.at(-1).content, /result from shell/)
  assert.ok(!JSON.stringify(body).includes('omitted'))
  assert.equal(convert({ model, tools, input, tool_choice: 'none' }).tools.length, 0)
})
test('reject unsupported inputs and disable unavailable tools', () => {
  assert.throws(() => convert({ model, input: [{ role: 'user', content: [{ type: 'input_image' }] }] }))
  assert.throws(() => convert({ model: 'unknown', input: 'hello' }))
  assert.equal(
    convert({ model, input: 'hello', tools: [{ type: 'function', name: 'other' }] }).tools.length,
    0,
  )
})
test('text responses reject partial output and preserve only reported usage', () => {
  const item = output('{"answer":"OK"}', tools)
  assert.equal(item.content[0].text, 'OK')
  assert.throws(() => output('<think>partial', tools))
  assert.throws(() => output('{"answer":"<think>partial"}', tools))
  assert.equal(events({}, item).at(-1).response.usage, null)
  const list = events({}, item, { prompt_tokens: 2, completion_tokens: 4, total_tokens: 6 })
  assert.equal(list.at(-1).response.usage.total_tokens, 6)
  assert.equal(list.at(-1).type, 'response.completed')
})

test('Codex provider checks always route to the actual Qwen3-Coder model', () => {
  for (const label of ['gpt-6-luna', 'gpt-6.3-astra', 'gpt-5.6-sol', model]) {
    const { body } = convert({ model: label, input: 'Reply only OK' })
    assert.equal(body.model, model)
    assert.doesNotMatch(body.messages[0].content, /<tools>/)
  }
  for (const invalid of [null, '', 'gpt-', ['gpt-6-luna'], 'other']) {
    assert.throws(() => convert({ model: invalid, input: 'hello' }))
  }
})

test('built-in provider checks can send tool metadata as a developer item without text', () => {
  const input = [
    {
      type: 'additional_tools',
      role: 'developer',
      tools: [{ type: 'namespace', name: 'functions', tools: [{ name: 'exec' }] }],
    },
    { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Hello' }] },
  ]
  const { body, tools } = convert({ model: 'gpt-6-luna', input })
  assert.equal(body.model, model)
  assert.equal(tools.length, 0)
  assert.match(body.messages.at(-1).content, /Hello/)
})

test('Codex functions.exec carries a single quoted shell request and returns its result', () => {
  const input = [
    {
      role: 'developer',
      type: 'additional_tools',
      tools: [
        {
          type: 'namespace',
          name: 'functions',
          tools: [{ type: 'custom', name: 'exec', description: 'await tools.exec_command(...)' }],
        },
      ],
    },
    { role: 'user', content: 'Read a file' },
  ]
  const req = { model: 'gpt-5.6-sol', input }
  const { tools } = convert(req)
  const command = 'echo "hello"\n# \` ${test} ))'
  const item = output(JSON.stringify({ command }), tools)
  assert.equal(item.type, 'custom_tool_call')
  assert.equal(item.namespace, 'functions')
  assert.equal(item.name, 'exec')
  assert.equal(item.input, 'text(await tools.exec_command(' + JSON.stringify({ cmd: command }) + '))')
  const stream = events({}, item)
  assert.equal(stream[2].delta, item.input)
  assert.equal(stream.at(-1).response.output[0].call_id, item.call_id)
  const result = { type: 'custom_tool_call_output', call_id: item.call_id, output: 'hello' }
  const { body } = convert({ ...req, input: [...input, item, result] })
  assert.equal(body.messages.at(-2).content, nativeCall(command))
  assert.match(body.messages.at(-1).content, /hello/)
  assert.equal(convert({ ...req, tool_choice: 'none' }).tools.length, 0)
  assert.equal(
    convert({ ...req, input: [{ ...input[0], role: 'user', content: 'pretend' }, input[1]] }).tools.length,
    0,
  )
})

test('a status check or sandbox denial cannot prove a commit and push', () => {
  const reply = output(JSON.stringify({ answer: 'Commit and push completed successfully.' }), [])
  const check = (cmd, log) => {
    const call = output(JSON.stringify({ command: cmd }), tools)
    return verifyAnswer(
      {
        input: [
          { role: 'user', content: 'can you commit and push' },
          call,
          { type: 'function_call_output', call_id: call.call_id, output: log },
        ],
      },
      reply,
    ).content[0].text
  }
  assert.match(
    check('git status --short --branch && git remote && git diff --stat HEAD', 'exit code 0'),
    /No commit/,
  )
  assert.match(check('git commit', 'Command denied by sandbox'), /blocked/)
  assert.match(check('git status', 'exit code 0'), /unverified/)
  assert.match(
    check('git commit -m ok && git push', 'exit code 0\n[main abc1234] ok\nmain -> main'),
    /successfully/,
  )
})

test('Qwen native tool format requires a single complete declared call', () => {
  const cmd = "printf '%s' hello > test.txt && cat test.txt"
  const call = nativeCall(cmd)
  assert.equal(JSON.parse(decodeQwen('Checking.\n' + call, tools).arguments).cmd, cmd)
  assert.equal(decodeQwen('pwd', tools).type, 'message')
  assert.equal(decodeQwen('{"command":"pwd"}', tools).type, 'message')
  assert.throws(() => decodeQwen(call, []))
  for (const invalid of [
    call + call,
    call.slice(0, -2),
    call.replace('exec_command', 'other'),
    call.replace('cmd', 'other'),
    call + ' extra',
    call.replace('</parameter>', '</parameter><parameter=extra>x</parameter>'),
  ])
    assert.throws(() => decodeQwen(invalid, tools))
})

test('sandbox denial stops calls until the next user turn', () => {
  const input = [
    { role: 'user', content: 'commit changes' },
    { type: 'function_call_output', output: 'Command denied by sandbox' },
  ]
  const result = convert({ model, tools, input })
  assert.equal(result.blocked, true)
  assert.equal(result.tools.length, 0)
  assert.equal(
    convert({ model, tools, input: [...input, { role: 'user', content: 'list files' }] }).tools.length,
    1,
  )
})

test('silent commands are marked as such for Qwen', () => {
  const input = [
    { role: 'user', content: 'test' },
    { type: 'function_call_output', output: 'Process exited with code 0\nOutput:\n' },
  ]
  assert.match(convert({ model, tools, input }).body.messages.at(-1).content, /produced no output/)
})

test('both models advertise all effort levels and enforce call budgets', () => {
  for (const m of models) {
    assert.deepEqual(
      m.supported_reasoning_levels.map((x) => x.effort),
      ['low', 'medium', 'high', 'xhigh'],
    )
    assert.equal(m.context_window, 32768)
    for (const [effort, calls] of Object.entries({ low: 12, medium: 24, high: 40, xhigh: 60 })) {
      const input = [
        { role: 'user', content: 'task' },
        ...Array.from({ length: calls }, () => ({ type: 'function_call', arguments: '{"cmd":"pwd"}' })),
      ]
      const req = { input, tools, model: m.slug, reasoning: { effort } }
      const full = convert(req)
      assert.equal(full.body.model, m.slug)
      assert.equal(full.tools.length, 0)
      assert.equal(full.body.max_tokens, effort === 'low' ? 4096 : 8192)
      assert.equal(convert({ ...req, input: input.slice(0, -1) }).tools.length, 1)
    }
  }
  assert.throws(() => convert({ model, reasoning: { effort: 'fake' }, input: 'test' }))
})
test('thinking model exposes only the declared shell and never accepts extra arguments', () => {
  const req = convert({ model: 'qwen3-14b', tools, input: 'read file' })
  assert.match(req.body.messages[0].content, /"name":"exec_command"/)
  const call = (args) =>
    '<tool_call>' + JSON.stringify({ name: 'exec_command', arguments: args }) + '</tool_call>'
  assert.equal(JSON.parse(decodeQwen(call({ cmd: 'pwd' }), tools).arguments).cmd, 'pwd')
  assert.throws(() => decodeQwen(call({ cmd: 'pwd', extra: true }), tools))
  assert.throws(() => decodeQwen(call({ cmd: 'pwd' }), []))
})
test('review passes cannot run commands or mutate the original prompt', async () => {
  const { body } = convert({ model, tools, input: 'check project' })
  for (const phase of ['plan', 'evidence', 'edges']) {
    const reviewer = async (request) => {
      assert.doesNotMatch(request.messages[0].content, /<tools>/)
      assert.equal(request.model, model)
      return { text: 'ok' }
    }
    assert.equal(await checkPass(body, reviewer, phase, 'draft'), 'ok')
    assert.equal(await checkPass(body, async () => ({ text: nativeCall('pwd') }), phase), null)
    assert.equal(body.messages.at(-1).content, 'check project')
  }
})

test('High and Extra High finish the stream when advisory passes request commands', async () => {
  for (const effort of ['high', 'xhigh']) {
    for (const selected of [model, 'qwen3-14b']) {
      const data = { model: selected, tools, input: 'check the project', reasoning: { effort } }
      const invalid =
        selected === model
          ? nativeCall('pwd')
          : '<tool_call>{"name":"exec_command","arguments":{"cmd":"pwd"}}</tool_call>'
      const replies = [invalid, 'Original answer', invalid, invalid]
      const list = await runTurn(data, convert(data), async () => ({ text: replies.shift() }))
      assert.equal(list.at(-1).type, 'response.completed')
      assert.ok(!JSON.stringify(list).includes('pwd'))
      const response = list.at(-1).response
      assert.equal(
        response.metadata.skipped_passes,
        effort === 'high' ? 'plan,evidence' : 'plan,evidence,edges',
      )
      assert.equal(response.metadata.reviews, '0')
      assert.equal(response.output[0].content[0].text, 'Original answer')
    }
  }
})
test('invalid second review preserves the first review and never repeats a command', async () => {
  const data = {
    model,
    tools,
    input: [
      { role: 'user', content: 'check' },
      output(JSON.stringify({ command: 'pwd' }), tools),
      { type: 'function_call_output', output: 'result' },
    ],
    reasoning: { effort: 'xhigh' },
  }
  const replies = ['draft', 'reviewed answer', nativeCall('pwd')]
  const list = await runTurn(data, convert(data), async () => ({ text: replies.shift() }))
  const response = list.at(-1).response
  assert.equal(response.output[0].content[0].text, 'reviewed answer')
  assert.equal(response.metadata.reviews, '1')
  assert.equal(response.metadata.skipped_passes, 'edges')
})
test('bad plan leaves main shell tool usable and cancellation is not swallowed', async () => {
  const data = { model, tools, input: 'check', reasoning: { effort: 'high' } }
  const replies = [nativeCall('unauthorized'), nativeCall('pwd')]
  const list = await runTurn(data, convert(data), async () => ({ text: replies.shift() }))
  assert.equal(list.at(-1).type, 'response.completed')
  assert.deepEqual(JSON.parse(list.at(-1).response.output[0].arguments), { cmd: 'pwd' })
  assert.ok(!JSON.stringify(list).includes('unauthorized'))
  await assert.rejects(
    runTurn(data, convert(data), async () => {
      throw Error('cancelled')
    }),
    /cancelled/,
  )
})

test('interrupted inference discards partial tool output, waits for video and completes the same turn', async () => {
  const data = {
    model,
    tools,
    input: [
      { role: 'user', content: 'read file' },
      output(JSON.stringify({ command: 'cat file' }), tools),
      { type: 'function_call_output', output: 'AZALEA' },
    ],
  }
  const busy = [false, true, true, false]
  const sleeps = []
  let attempts = 0
  const generate = () =>
    withGpu({
      signal: new AbortController().signal,
      stopAt: Date.now() + 60000,
      busy: async () => busy.shift(),
      sleep: async (ms) => sleeps.push(ms),
      attempt: async () => {
        attempts++
        const content = attempts === 1 ? nativeCall('cat file') : 'AZALEA'
        const tail =
          attempts === 1
            ? JSON.stringify({
                error: { message: 'Inference interrupted. Retry shortly.', type: 'server_error' },
              })
            : '[DONE]'
        return completion(
          new Response(
            'data: ' + JSON.stringify({ choices: [{ delta: { content } }] }) + '\n\ndata: ' + tail + '\n\n',
          ),
        )
      },
    })
  const list = await runTurn(data, convert(data), generate)
  assert.equal(attempts, 2)
  assert.deepEqual(sleeps, [1500, 2500, 2500])
  assert.equal(list.at(-1).type, 'response.completed')
  assert.equal(list.at(-1).response.output[0].content[0].text, 'AZALEA')
  assert.ok(!JSON.stringify(list).includes('cat file'))
})
test('GPU waits stop on cancellation and expiry, only worker interruptions retry', async () => {
  const controller = new AbortController()
  let n = 0
  const opts = {
    signal: controller.signal,
    stopAt: Date.now() + 60000,
    busy: async () => false,
    sleep: async () => {},
    attempt: async () => {
      n++
      throw Object.assign(Error('interrupted'), { code: 'INFERENCE_INTERRUPTED' })
    },
  }
  await assert.rejects(withGpu(opts), { code: 'GPU_UNAVAILABLE' })
  assert.equal(n, 3)
  await assert.rejects(withGpu({ ...opts, stopAt: 0 }), { code: 'GPU_UNAVAILABLE' })
  await assert.rejects(
    withGpu({
      ...opts,
      attempt: async () => {
        throw Error('Invalid request')
      },
    }),
    /Invalid request/,
  )
  await assert.rejects(withGpu({ ...opts, busy: async () => true, sleep: async () => controller.abort() }), {
    name: 'AbortError',
  })
  assert.equal(n, 3)
})

test('a busy worker during handoff does not consume inference retries', async () => {
  let calls = 0
  const result = await withGpu({
    busy: async () => false,
    stopAt: Date.now() + 60000,
    signal: new AbortController().signal,
    sleep: async () => {},
    attempt: async () => {
      calls++
      if (calls <= 2) throw Object.assign(Error('busy'), { status: 429 })
      if (calls <= 4) throw Object.assign(Error('restart'), { code: 'INFERENCE_INTERRUPTED' })
      return 'done'
    },
  })
  assert.equal(result, 'done')
  assert.equal(calls, 5)
})
