import { apiCapabilities as c } from './video-policy.mjs'
import { topicNames } from './guide.mjs'
import { meetModes, meetCameras } from './meet-routes.mjs'

const text = { type: 'string' }
const enumeration = (values) => ({ type: 'string', enum: values })
const scriptMode = enumeration(c.mode.filter((mode) => mode !== 'image'))
const object = (properties) => ({ type: 'object', properties })
const input = { $ref: '#/components/schemas/Generation' }
const productionInput = { $ref: '#/components/schemas/Production' }
const productionJobRef = { $ref: '#/components/schemas/ProductionJob' }
const mediaRef = { $ref: '#/components/schemas/Media' }
const imageInput = {
  mode: enumeration(['image']),
  referenceImage: { ...text, description: 'Completed Studio image or opening still job ID (gen_...), or uploaded photo ID (media_...). Replaces the default portraits.' },
  prompt: { ...text, minLength: 1, maxLength: 1200, description: 'Describe a new photograph of Matthew.' },
  aspectRatio: { ...enumeration(Object.keys(c.image.sizes)), default: '4:5' },
  seed: { type: 'integer', minimum: 0, maximum: 4294967295 },
}
const sceneVideoInput = {
  mode: enumeration(['video']),
  referenceImage: { ...text, description: 'Opening image from Studio (gen_...) or local media (media_...). Omit subject when using a reference.' },
  prompt: { ...text, minLength: 1, maxLength: 1200, description: 'Describe the action in one silent shot.' },
  subject: { ...enumeration(c.sceneVideo.subjects), default: 'scene' },
  aspectRatio: { ...enumeration(Object.keys(c.sceneVideo.sizes)), default: '16:9' },
  seconds: { type: 'integer', enum: c.sceneVideo.seconds, default: 3 },
  seed: imageInput.seed,
}
const script = object({
  worker: {
    ...enumeration(c.worker),
    description:
      'Ming 3.0 Tuned runs locally. RunPod renders wide video only.',
  },
  videoWorker: enumeration(['local', 'runpod']),
  voiceWorker: enumeration(['local']),
  recordingFrom: text,
  scene: text,
  angle: text,
  coverage: enumeration(['face', 'upper-body']),
  background: object({ type: enumeration(['office', 'transparent']) }),
  camera: object({
    style: enumeration(c.camera),
    movement: enumeration(['slow-push', 'cinematic']),
    mode: enumeration(['single', 'multi']),
    angles: { type: 'array', items: text },
    cuts: enumeration(['automatic']),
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
  text,
  brief: text,
  preset: enumeration(Object.keys(c.presets)),
  priority: enumeration(c.priority),
  mode: scriptMode,
  scheduledAt: { type: 'string', format: 'date-time' },
  voice: {
    oneOf: [
      enumeration(c.voice),
      object({
        worker: enumeration(['local']),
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
    maxItems: c.maxLinesNeural,
    description: 'Up to 30 lines with detail/live or 2000 with hybrid neural video',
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
        mode: scriptMode,
        camera: enumeration(c.camera),
        encoder: enumeration(c.encoder),
        background: enumeration(c.background),
        audio: { type: 'boolean' },
        captions: { type: 'boolean' },
        review: { type: 'boolean' },
        quality: enumeration(['standard', 'cinematic']),
        resolution: enumeration(['1080p', '512x512']),
        fps: { type: 'integer', enum: [25, 30] },
      }),
      {
        type: 'array',
        items: enumeration(['video', 'audio', 'transcript', 'script', 'review', 'captions']),
      },
    ],
  },
})
const jobRef = { $ref: '#/components/schemas/Job' }
const cloudRef = { $ref: '#/components/schemas/GPU' }
const jobs = { type: 'array', items: jobRef }
const jsonContent = (schema) => ({ 'application/json': { schema } })
const flag = { type: 'boolean' }
const number = { type: 'number' }
const timestamp = { type: 'integer', format: 'int64', description: 'Unix milliseconds' }
const image = { schema: { type: 'string', format: 'binary' } }
const paths = {}
function operation(method, path, summary, code = 200, schema) {
  const parameters = [...path.matchAll(/\{(\w+)\}/g)].map(([, name]) => ({
    name,
    in: 'path',
    required: true,
    schema: text,
  }))
  if (code === 202 && !path.startsWith('cloud/'))
    parameters.push({ name: 'Idempotency-Key', in: 'header', schema: text })
  const op = {
    operationId: method + '_' + path.replace(/[{}]/g, '').replace(/[^A-Za-z0-9]+/g, '_'),
    summary,
    parameters,
    responses: {
      [code]: { description: summary },
      default: { description: 'JSON error', content: jsonContent(object({ error: text })) },
    },
  }
  if (schema) op.requestBody = { required: true, content: { 'application/json': { schema } } }
  paths['/v1/' + path] ??= {}
  paths['/v1/' + path][method] = op
  return op
}
for (const name of [
  'queue',
  'generations',
  'presets',
  'voices',
  'avatars',
  'scenes',
  'capabilities',
  'health',
])
  operation('get', name, 'Read ' + name)
paths['/v1/scenes'].get.responses[200].content = jsonContent({
  type: 'array',
  items: object({ scene: text, angle: text, key: text, upperBody: flag, available: flag, preview: text }),
})
operation('get', 'scenes/{key}.jpg', 'Preview a registered shot').responses[200].content = {
  'image/jpeg': { schema: { type: 'string', format: 'binary' } },
}
operation('get', 'guide.md', 'Read the Studio API user guide').responses[200].content = {
  'text/plain': { schema: text },
}
operation('get', 'guide/openapi.json', 'Read the API schema for Studio clients').responses[200].content =
  jsonContent({ type: 'object' })
const guideExample = object({ method: text, endpoint: text, body: { type: 'object' },
  poll: text, files: { type: 'array', items: text } })
const guideFields = { version: text, readOnly: flag, rules: { type: 'array', items: text }, links: { type: 'object', additionalProperties: text } }
operation('get', 'guide', 'Discover Studio workflows and request examples').responses[200].content =
  jsonContent(object({ ...guideFields, name: text,
    quickstart: object({ request: guideExample, steps: { type: 'array', items: text } }),
    topics: { type: 'array', items: object({ id: enumeration(topicNames), title: text, path: text }) } }))
const topicGuide = operation('get', 'guide/{topic}', 'Get task-specific guidance and request examples')
topicGuide.parameters[0].schema = enumeration(topicNames)
topicGuide.responses[200].content = jsonContent(object({
  ...guideFields, topic: enumeration(topicNames), title: text, tips: { type: 'array', items: text },
  options: { type: 'object' }, upload: { type: 'object' }, states: { type: 'array', items: text },
  examples: { type: 'array', items: guideExample },
}))
operation('get', 'cloud', 'Read RunPod queue worker availability')
const enable = operation('post', 'cloud/enable', 'Start one paid RunPod session for up to 30 minutes', 202, {
  ...object({
    minutes: { type: 'integer', enum: [30] },
    dryRun: { type: 'boolean', enum: [true], description: 'Check access and current secure RTX 4090 availability without starting a GPU. Omit only for an approved paid launch.' },
  }),
  required: ['minutes'],
  additionalProperties: false,
})
enable.description = 'Use a Studio bearer token. Include dryRun: true to check access for free. Omit it only with approval for paid compute. Setup counts towards the limit. Stops after five idle minutes. Poll GET /v1/cloud for online status.'
enable.responses[200] = { description: 'Access and capacity check. Inspect capacity.available and capacity.detail. No GPU was started or reserved.',
  content: jsonContent(object({
    dryRun: flag, minutes: { type: 'integer', enum: [30] }, status: text,
    capacity: object({ available: flag, detail: text, rate: number, dataCenterIds: { type: 'array', items: text } }),
  })) }
enable.responses[403] = { description: 'Use a Studio bearer token for public activation.' }
enable.responses[409] = { description: 'GPU already allocated or changing state. The deadline is unchanged.' }
enable.responses[422] = { description: 'Expected minutes: 30 and optionally dryRun: true.' }
const liveSession = object({
  id: text, status: enumeration(['waiting', 'connected', 'ended']), worker: enumeration(['local', 'runpod']),
  voice: enumeration(['ming-tuned']), transcript: flag, stopAt: timestamp,
})
function liveOperation(method, path, summary, code, schema, response) {
  const op = operation(method, 'live/' + path, summary, code, schema)
  op.parameters = op.parameters.filter(p => p.in !== 'header')
  op.responses[code].content = jsonContent(response)
}
liveOperation('get', 'status', 'Check live conversation and speech GPU availability', 200, null,
  object({ enabled: flag, busy: flag, voice: text, cloud: cloudRef }))
liveOperation('post', 'enable', 'Start a separate paid 30-minute Ming GPU and send the approved voice reference', 202,
  { ...object({ minutes: { type: 'integer', enum: [30] } }), required: ['minutes'], additionalProperties: false }, cloudRef)
liveOperation('post', 'sessions', 'Reserve a conversation for the caller to join on the Studio Mac', 201,
  { ...object({ worker: enumeration(['local', 'runpod']) }), required: ['worker'], additionalProperties: false },
  object({ ...liveSession.properties, joinUrl: text }))
liveOperation('get', 'sessions/{id}', 'Check a conversation', 200, null, liveSession)
liveOperation('post', 'sessions/{id}/end', 'Disconnect a conversation', 200,
  { ...object({}), additionalProperties: false }, liveSession)
liveOperation('get', 'sessions/{id}/transcript', 'Read opt-in captions until 30 minutes after the call', 200, null,
  object({ ...liveSession.properties, captions: { type: 'array', items: object({ speaker: text, text, at: timestamp }) } }))
const meetMode = enumeration(meetModes), meetCamera = enumeration(meetCameras)
const meetSession = object({
  id: text, path: text, mode: meetMode, camera: meetCamera,
  status: enumeration(['starting','joining','waiting','connected','ending','ended','failed']),
  speech: enumeration(['disabled','idle','queued','thinking','generating','playing','failed']),
  sync: enumeration(['off','pending','saved','retrying']), entries: number, savedEntries: number,
  savedCharacters: number, lastSavedAt: number, lastTranscriptAt: number,
  recording: flag, recordingError: flag, sendingVideo: flag, captions: flag, heardAudio: flag,
  cameraError: flag, speechRejected: flag, createdAt: number, joinedAt: number, endedAt: number,
  workspaceId: { type: 'string', nullable: true }, recordId: text, draft: text, error: text,
  files: object({ audio: text, video: text }),
})
function meetOperation(method, path, summary, response, fields, required = []) {
  const code = fields ? 202 : 200
  const op = operation(method, 'meet/' + path, summary, code,
    fields && { ...object(fields), ...(required.length ? { required } : {}), additionalProperties: false })
  op.responses[code].content = jsonContent(response)
  if (fields) op.responses[200] = { description: 'Replay of an accepted request', content: jsonContent(meetSession) }
  if (path.endsWith('/say')) op.parameters.find(p => p.in === 'header').required = true
  return op
}
meetOperation('get','status','Check whether the Mac is in a Google Meet call',object({
  busy: flag, activeId: text, voice: text, worker: text, recordsOnAdmission: flag,
  modes: { type: 'array', items: meetMode }, cameras: { type: 'array', items: meetCamera },
}))
const joinMeet = meetOperation('post','sessions','Join Google Meet with recording and transcription',meetSession,{
  url: text, mode: meetMode, camera: meetCamera, consent: flag, dryRun: flag,
  workspace: { ...text, maxLength: 160 }, title: { ...text, maxLength: 180 },
}, ['url'])
joinMeet.description = 'Send consent=true and an Idempotency-Key to join. Use dryRun=true for validation only. Omit workspace and title for local-only storage.'
joinMeet.responses[200] = { description: 'Validation or replay', content: jsonContent({ oneOf: [
  { ...meetSession, required: ['id'] }, { ...object({ dryRun: flag, busy: flag, mode: meetMode, camera: meetCamera, sync: flag }), required: ['dryRun'] },
] }) }
meetOperation('get','sessions/{id}','Check admission, media and private draft sync',meetSession)
meetOperation('get','sessions/{id}/transcript','Read automatic transcript lines',object({ id: text, lines: { type:'array', items:text } }))
for (const [action, summary, fields] of [
  ['say','Speak a line with local Ming Tuned', { text: { ...text, minLength: 1, maxLength: 210 } }],
  ['mode','Switch between speaking modes or lock speech off', { mode: meetMode }],
  ['camera','Change the camera', { camera: meetCamera }],
  ['nod','Nod once with a portrait', {}], ['end','Leave and save the call', {}],
]) meetOperation('post','sessions/{id}/'+action,summary,meetSession,fields,Object.keys(fields))
for (const media of ['audio','video'])
  operation('get','meet/sessions/{id}/'+media,'Download the saved '+media).responses[200].content = { [media+'/mp4']: image }
operation('get', 'media', 'List uploaded production media')
operation('get', 'media/{id}', 'Read uploaded media metadata')
operation('get', 'media/{id}/content', 'Download uploaded media')
operation('get', 'productions', 'List production timelines')
operation('get', 'productions/{id}', 'Get production status and section progress')
operation('get', 'productions/{id}/input', 'Get the original production timeline')
operation('post', 'productions', 'Submit a timeline production', 202, productionInput)
operation(
  'post',
  'productions/{id}/sections/{sectionId}/regenerate',
  'Create a revision that reuses unchanged sections',
  202,
  object({
    duration: number,
    visual: { type: 'object' },
    speech: { type: 'object' },
    transitionIn: { type: 'object' },
    overlays: { type: 'array', items: { type: 'object' } },
  }),
)
for (const op of ['pause', 'resume', 'retry', 'promote', 'cancel'])
  operation('post', 'productions/{id}/' + op, op + ' production')
operation('post', 'media', 'Upload video, image or audio for productions', 201).requestBody = {
  required: true,
  content: {
    'video/mp4': image,
    'video/quicktime': image,
    'video/webm': image,
    'image/jpeg': image,
    'image/png': image,
    'image/webp': image,
    'audio/mpeg': image,
    'audio/wav': image,
    'audio/mp4': image,
  },
}
operation(
  'post',
  'cloud/start',
  'Start the dedicated queue GPU on this Mac',
  202,
  object({
    hours: { type: 'number', enum: [0.5, 1, 2] },
    keepWarm: {
      type: 'boolean',
      default: false,
      description: 'Keep the GPU allocated while idle through the selected time limit.',
    },
  }),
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
operation('post', 'assets', 'Upload a room image', 201).requestBody = {
  required: true,
  content: { 'image/jpeg': image, 'image/png': image },
}
// Describe the response shapes used by clients to wait for and deliver jobs.
for (const [url, methods] of Object.entries(paths)) {
  for (const [method, operation] of Object.entries(methods)) {
    const path = url.slice(4)
    const response = operation.responses[202] ?? operation.responses[201] ?? operation.responses[200]
    let schema
    if (path.startsWith('live/') || path.startsWith('meet/')) continue
    if (path === 'health') schema = object({ ready: flag, running: flag })
    else if (path === 'cloud' || path.startsWith('cloud/')) schema = cloudRef
    else if (path === 'queue' || (path === 'generations' && method === 'get'))
      schema = object({
        paused: flag,
        running: flag,
        workers: number,
        waiting: number,
        cloud: cloudRef,
        jobs,
      })
    else if (path.startsWith('queue/')) schema = object({ paused: flag })
    else if (path === 'batches') schema = object({ jobs })
    else if (path === 'assets') schema = object({ id: text })
    else if (path === 'media' && method === 'get') schema = { type: 'array', items: mediaRef }
    else if (path === 'media' || path === 'media/{id}') schema = mediaRef
    else if (path === 'media/{id}/content') response.content = { '*/*': image }
    else if (path === 'productions' && method === 'get') schema = { type: 'array', items: productionJobRef }
    else if (path === 'productions/{id}/input') schema = productionInput
    else if (path.startsWith('productions/')) schema = productionJobRef
    else if (path === 'productions') schema = productionJobRef
    else if (path.endsWith('/input') || path.endsWith('/recording-copy')) schema = input
    else if (path === 'generations' || path.startsWith('generations/')) schema = jobRef
    else if (path === 'events') response.content = { 'text/event-stream': { schema: text } }
    else if (path.startsWith('files/')) response.content = { '*/*': image }
    if (schema) response.content = jsonContent(schema)
  }
}
export const spec = {
  openapi: '3.0.3',
  info: {
    title: 'Fewzen Generation',
    version: '1.5.0',
    description: 'Start with GET /v1/guide for workflows and examples. GET /llms.txt contains the full manual.',
  },
  components: {
    schemas: {
      GPU: object({
        status: enumeration(['offline', 'starting', 'connecting', 'online', 'stopping', 'expired', 'error']),
        stopAt: timestamp,
        rateLimit: number,
        keepWarm: flag,
        busy: flag,
        wide: flag,
        studio: flag,
        pcm16: flag,
        scenePortrait: flag,
        detail: text,
      }),
      Job: {
        ...object({
          id: text,
          title: text,
          reference: text,
          mode: enumeration(c.mode),
          worker: enumeration(['local', 'runpod']),
          voiceWorker: enumeration(['local', 'runpod']),
          engine: text,
          sceneVideo: object({
            referenceImage: sceneVideoInput.referenceImage,
            subject: sceneVideoInput.subject,
            aspectRatio: sceneVideoInput.aspectRatio,
            seconds: sceneVideoInput.seconds,
            seed: sceneVideoInput.seed,
            width: number,
            height: number,
            fps: number,
          }),
          image: object({
            subject: enumeration(['matthew', 'reference']),
            referenceImage: imageInput.referenceImage,
            aspectRatio: imageInput.aspectRatio,
            seed: imageInput.seed,
            width: number,
            height: number,
          }),
          profile: enumeration([...c.cloudProfiles, 'classic']),
          canReuseRecording: flag,
          angles: { type: 'array', items: text },
          recordingFrom: text,
          scene: text,
          coverage: enumeration(['face', 'upper-body']),
          status: enumeration([
            'queued',
            'paused',
            'running',
            'cancelling',
            'cancelled',
            'completed',
            'failed',
          ]),
          phase: enumeration(['voice', 'gpu', 'compose']),
          stage: text,
          progress: number,
          position: number,
          attempts: number,
          etaSeconds: number,
          duration: number,
          created: timestamp,
          started: timestamp,
          scheduledAt: timestamp,
          finished: timestamp,
          error: text,
          timings: { type: 'object', additionalProperties: number },
          files: {
            type: 'object',
            additionalProperties: text,
            description:
              'Relative download paths. Use image for the portrait PNG, video or presenter, audio or bundle.',
          },
        }),
        required: ['id', 'worker', 'status', 'files'],
      },
      Generation: {
        ...object({
          ...script.properties, ...imageInput, ...sceneVideoInput, mode: enumeration(c.mode),
          aspectRatio: enumeration([...new Set([...imageInput.aspectRatio.enum, ...sceneVideoInput.aspectRatio.enum])]),
          prompt: { ...text, minLength: 1, maxLength: 1200, description: 'Image or silent scene description' },
        }),
        additionalProperties: false,
        oneOf: [
          {
            ...script,
            additionalProperties: false,
            oneOf: ['text', 'brief', 'lines', 'recordingFrom'].map((k) => ({ required: [k] })),
          },
          ...[imageInput, sceneVideoInput].map((fields) => ({
            ...object({
              ...fields,
              worker: enumeration(['local']),
              title: text,
              priority: script.properties.priority,
              reference: text,
              scheduledAt: script.properties.scheduledAt,
            }),
            required: ['mode', 'prompt'],
            additionalProperties: false,
          })),
        ],
        example: { title: 'Welcome', text: 'Welcome to Fewzen.' },
      },
      Media: object({
        id: text,
        name: text,
        kind: enumeration(['image', 'video', 'audio']),
        mime: text,
        size: number,
        sha256: text,
        width: number,
        height: number,
        duration: number,
        url: text,
      }),
      ProductionJob: object({
        id: text,
        kind: enumeration(['production']),
        title: text,
        status: enumeration(['queued', 'running', 'completed', 'failed', 'cancelled']),
        stage: text,
        progress: number,
        duration: number,
        error: text,
        segments: {
          type: 'array',
          items: object({
            id: text,
            type: enumeration(['avatar', 'title', 'media', 'screen', 'graphic', 'spacer']),
            jobId: text,
            status: text,
            progress: number,
            stage: text,
            duration: number,
            error: text,
          }),
        },
        files: {
          type: 'object',
          additionalProperties: text,
          description:
            'Download paths for video, audio, captions, vtt, thumbnail, timeline, section clips and bundle.',
        },
      }),
      Production: {
        ...object({
          title: { ...text, maxLength: 160 },
          format: object({
            width: { type: 'integer', enum: [1920] },
            height: { type: 'integer', enum: [1080] },
            fps: { type: 'integer', enum: [30] },
          }),
          timeline: {
            type: 'array',
            minItems: 1,
            maxItems: 120,
            items: object({
              id: text,
              duration: {
                type: 'number',
                description: 'Required for non-avatar sections; speech sets avatar duration.',
              },
              visual: object({
                type: enumeration(['avatar', 'title', 'media', 'screen', 'graphic', 'spacer']),
              }),
              speech: object({
                text,
                generator: enumeration(c.generator),
                mastering: enumeration(c.mastering),
                language: enumeration(c.language),
                pronunciation: { type: 'object' },
                delivery: enumeration(c.delivery),
                takes: { type: 'integer', enum: c.takes },
              }),
              transitionIn: object({
                type: enumeration(['cut', 'fade', 'fadeblack', 'slideleft', 'wipeleft', 'circleopen']),
                duration: { type: 'number', minimum: 0.1, maximum: 2 },
              }),
              overlays: { type: 'array', maxItems: 12, items: { type: 'object' } },
            }),
          },
          audio: object({ music: { type: 'object' }, effects: { type: 'array', items: { type: 'object' } } }),
          thumbnail: object({ sectionId: text, at: number }),
          priority: enumeration(c.priority),
          webhook: { type: 'string', format: 'uri' },
        }),
        required: ['timeline'],
        example: {
          title: 'Fewzen introduction',
          timeline: [
            { id: 'opening', duration: 2, visual: { type: 'title', headline: 'Meetings, remembered.' } },
            {
              id: 'host',
              visual: { type: 'avatar', scene: 'podcast', angle: 'host' },
              speech: { text: 'Welcome to Fewzen.' },
            },
            {
              id: 'facts',
              duration: 3,
              visual: {
                type: 'graphic',
                template: 'bars',
                title: 'Outcomes',
                items: [{ label: 'Actions', value: 8 }],
              },
            },
          ],
        },
      },
    },
  },
  paths,
}

// Keep platform controls in the complete operator schema only.
export const clientSpec = {
  ...spec,
  security: [{ bearerAuth: [] }],
  components: {
    ...spec.components,
    securitySchemes: { bearerAuth: { type: 'http', scheme: 'bearer' } },
  },
  paths: {
    ...Object.fromEntries(Object.entries(paths).filter(([path]) =>
      !path.startsWith('/v1/cloud/') && !path.startsWith('/v1/queue/')).map(([path, ops]) =>
      [path, path.startsWith('/v1/live/') || path.startsWith('/v1/meet/') ? Object.fromEntries(Object.entries(ops).map(([method, op]) =>
        [method, { ...op, security: [{ bearerAuth: [] }] }])) : ops])),
    '/v1/cloud/enable': { post: { ...enable, security: [{ bearerAuth: [] }] } },
  },
}
