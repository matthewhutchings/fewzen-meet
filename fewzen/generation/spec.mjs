import { capabilities as c } from './options.mjs'

const text = { type: 'string' }
const enumeration = (values) => ({ type: 'string', enum: values })
const object = (properties) => ({ type: 'object', properties })
const input = { $ref: '#/components/schemas/Generation' }
const script = object({
  worker: {
    ...enumeration(c.worker),
    description:
      'Defaults to RunPod video with Mac narration. Explicit runpod alone selects cloud speech too.',
  },
  videoWorker: enumeration(['local', 'runpod']),
  voiceWorker: enumeration(['local', 'runpod']),
  recordingFrom: text,
  background: object({ type: enumeration(['office', 'transparent']) }),
  camera: object({
    style: enumeration(c.camera),
    movement: enumeration(['slow-push']),
    tracking: { type: 'boolean' },
    framing: enumeration(['wide', 'medium', 'close']),
  }),
  profile: enumeration(c.cloudProfiles),
  zoom: { type: 'number', minimum: 1, maximum: 1.3 },
  framing: enumeration(['wide', 'medium', 'close']),
  quality: enumeration(['hd']),
  resolution: enumeration(['1080p', '512x512']),
  fps: { type: 'integer', enum: [25, 30] },
  title: text,
  reference: text,
  performance: object({
    pose: object(
      Object.fromEntries(
        Object.entries(c.poseLimits).map(([key, [minimum, maximum]]) => [
          key,
          { type: 'number', minimum, maximum, default: 0 },
        ]),
      ),
    ),
    style: enumeration(c.style3d),
    emotion: enumeration(c.emotion3d),
    ...Object.fromEntries(
      ['intensity', 'headMovement', 'eyeContact'].map((k) => [k, { type: 'number', minimum: 0, maximum: 1 }]),
    ),
    gestures: enumeration(['natural', 'off']),
    blink: enumeration(['adaptive', 'off']),
    breathing: { type: 'boolean' },
    hands: { type: 'boolean' },
    motionClip: enumeration(c.motionClip),
    posture: enumeration(['standing', 'seated']),
    seed: { type: 'integer', minimum: 0, maximum: 4294967295 },
  }),
  text,
  brief: text,
  preset: enumeration(Object.keys(c.presets)),
  priority: enumeration(c.priority),
  mode: enumeration(c.mode),
  scheduledAt: { type: 'string', format: 'date-time' },
  voice: {
    oneOf: [
      enumeration(c.voice),
      object({
        worker: enumeration(['local', 'runpod']),
        name: enumeration(c.voice),
        mastering: enumeration(c.mastering),
        generator: enumeration(c.generator),
        delivery: enumeration(c.delivery),
        takes: { type: 'integer', enum: c.takes },
        language: enumeration(c.language),
        pronunciation: { type: 'object' },
      }),
    ],
  },
  avatar: object({
    portrait: enumeration(c.portrait),
    engine: enumeration(c.engine),
    mouth: enumeration(c.mouth),
  }),
  portrait: enumeration(c.portrait),
  engine: enumeration([...c.engine, 'neural']),
  mouth: enumeration(c.mouth),
  language: enumeration(c.language),
  pronunciation: { type: 'object', additionalProperties: text },
  source: { type: 'object' },
  room: text,
  webhook: { type: 'string', format: 'uri' },
  lines: {
    type: 'array',
    minItems: 1,
    maxItems: c.maxLines3d,
    description: 'Up to 30 lines with detail/live or 2000 with 3d',
    items: {
      ...object({
        line: { ...text, maxLength: 210 },
        pace: { type: 'number', minimum: 0.8, maximum: 1.2 },
        pause: { type: 'integer', minimum: 160, maximum: 2400 },
        cue: enumeration(c.cue),
        emotion: enumeration(c.emotion),
        expression: enumeration(c.expression),
        seed: { type: 'integer', minimum: 0, maximum: 4294967295 },
        services: { type: 'array', items: text },
      }),
      required: ['line'],
    },
  },
  output: {
    oneOf: [
      object({
        mode: enumeration(c.mode),
        camera: enumeration(c.camera),
        encoder: enumeration(c.encoder),
        background: enumeration(c.background),
        followCamera: {
          type: 'boolean',
          description: 'Track the cinematic camera with head and eyes. Defaults to true.',
        },
        audio: { type: 'boolean' },
        captions: { type: 'boolean' },
        review: { type: 'boolean' },
        quality: enumeration(c.quality3d),
        resolution: enumeration(['720p', '1080p', '2160p', '512x512']),
        fps: { type: 'integer', enum: [25, 30] },
      }),
      {
        type: 'array',
        items: enumeration(['video', 'audio', 'transcript', 'script', 'review', 'captions']),
      },
    ],
  },
})
const paths = {}
function operation(method, path, summary, code = 200, schema) {
  const parameters = [...path.matchAll(/\{(\w+)\}/g)].map(([, name]) => ({
    name,
    in: 'path',
    required: true,
    schema: text,
  }))
  if (code === 202 && !path.startsWith('cloud/')) parameters.push({ name: 'Idempotency-Key', in: 'header', schema: text })
  const op = {
    summary,
    parameters,
    responses: { [code]: { description: summary }, default: { description: 'JSON error' } },
  }
  if (schema) op.requestBody = { required: true, content: { 'application/json': { schema } } }
  paths['/v1/' + path] ??= {}
  paths['/v1/' + path][method] = op
  return op
}
for (const name of ['queue', 'generations', 'presets', 'voices', 'avatars', 'capabilities', 'health'])
  operation('get', name, 'Read ' + name)
operation('get', 'guide.md', 'Read the AI agent guide').responses[200].content = { 'text/plain': { schema: text } }
operation('get', 'cloud', 'Read RunPod queue worker availability')
operation(
  'post',
  'cloud/start',
  'Start the dedicated queue GPU on this Mac',
  202,
  object({ hours: { type: 'number', enum: [0.5, 1, 2] }, keepWarm: { type: 'boolean', default: false, description: 'Keep the GPU allocated while idle through the selected time limit.' } }),
)
operation('post', 'cloud/stop', 'Release the idle queue GPU on this Mac', 202, object({}))
operation('get', 'events', 'Stream queue snapshots as server-sent events')
operation('get', 'generations/{id}', 'Get status and file URLs')
operation('get', 'generations/{id}/recording-copy', 'Build a neural request with the original recording')
operation('get', 'generations/{id}/input', 'Get original input')
operation('get', 'files/{id}/{name}', 'Read a published artifact')
operation('post', 'generations', 'Submit one job', 202, input)
operation('post', 'batches', 'Submit up to 50 jobs', 202, {
  ...object({ jobs: { type: 'array', items: input, minItems: 1, maxItems: 50 } }),
  required: ['jobs'],
})
operation(
  'post',
  'generations/{id}/regenerate',
  'Create a new job with overrides',
  202,
  script,
).requestBody.required = false
for (const op of ['pause', 'resume', 'retry', 'promote', 'cancel'])
  operation('post', 'generations/{id}/' + op, op + ' job')
for (const op of ['pause', 'resume']) operation('post', 'queue/' + op, op + ' queue')
const image = { schema: { type: 'string', format: 'binary' } }
operation('post', 'assets', 'Upload a room image', 201).requestBody = {
  required: true,
  content: { 'image/jpeg': image, 'image/png': image },
}
export const spec = {
  openapi: '3.0.3',
  info: { title: 'Fewzen Generation', version: '1.0.0' },
  components: {
    schemas: {
      Generation: {
        ...script,
        additionalProperties: false,
        oneOf: ['text', 'brief', 'lines', 'recordingFrom'].map((k) => ({ required: [k] })),
        example: { title: 'Welcome', text: 'Welcome to Fewzen.' },
      },
    },
  },
  paths,
}
