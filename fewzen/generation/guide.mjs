// Discovery responses never include job history, user media or credentials.
import { readFile } from 'node:fs/promises'
import { apiCapabilities as caps } from './video-policy.mjs'
import { productionCapabilities } from './production.mjs'
import { meetModes, meetCameras } from './meet-routes.mjs'

export const markdown = () => readFile(new URL('./AI-GUIDE.md', import.meta.url), 'utf8')
export const guideVersion = '1.4.0'
const links = {
  index: '/v1/guide', manual: '/v1/guide.md', openapi: '/v1/guide/openapi.json',
  capabilities: '/v1/capabilities', health: '/v1/health', queue: '/v1/queue', cloud: '/v1/cloud',
}
const rules = [
  'Use the supplied API origin for all relative paths. Send your Bearer token in the Authorization header when required.',
  'Use prompt for stills or silent scenes and text or lines for speech. Plain presenter video defaults to RunPod. Set worker to local for local-only jobs.',
  'Only Ming Tuned narrates. Images, custom photo references and silent clips use local processing.',
  'Cloud video can incur charges and transfer audio and avatar imagery. Choose a processing option authorised for your content.',
  'For each new generation send Content-Type application/json and a fresh Idempotency-Key. Retry a timeout with the same key and unchanged body. Verify completed files before reporting success.',
]
const generation = '/v1/generations'
const example = (body, files, endpoint = generation) => ({
  method: 'POST', endpoint, body, poll: endpoint + '/{id}', files,
})
const audio = {
  mode: 'audio', worker: 'local', voice: { generator: 'ming-tuned', delivery: 'conversational' },
  text: 'You know what surprised me? We actually finished early.',
}
const scene = {
  mode: 'video', worker: 'local', seconds: 3, aspectRatio: '16:9',
  prompt: 'A red sailboat glides across a mountain lake at sunset. The camera follows slowly.',
}
const topics = {
  script: {
    title: 'Prepare a script without rendering',
    tips: ['Keep one idea per spoken beat. Read it aloud and shorten awkward sentences.',
      'Use text for approved wording. Use brief to request a draft. Review factual claims.'],
    examples: [example({ worker: 'local', mode: 'script', text: audio.text }, ['script', 'transcript'])],
  },
  audio: {
    title: 'Generate conversational Matthew narration',
    tips: ['Use contractions, questions and pauses where a person would naturally hesitate. Keep stage directions out of spoken text.',
      'Preview names and pacing in a short audio job before a full film. For an approved take, see recording.'],
    options: { voice: caps.voice, generator: caps.generator, language: caps.language, delivery: caps.delivery,
      takes: caps.takes, pace: caps.pace, pauseMs: caps.pause, charactersPerLine: caps.maxCharacters },
    examples: [example(audio, ['audio', 'aac', 'timing'])],
  },
  image: {
    title: 'Generate or edit a still photograph',
    tips: ['By default Studio uses the two saved Matthew portraits. Specify framing, light, clothing, expression and setting.',
      'For a different reference see references. To keep the same composition, save image.seed and reuse the same settings.',
      'Approve the face and framing before animating the image.'],
    options: caps.image,
    examples: [example({ worker: 'local', mode: 'image', aspectRatio: '16:9',
      prompt: 'Matthew in a navy jumper by a café window, soft morning light, relaxed smile, medium close-up.' }, ['image', 'thumbnail'])],
  },
  'scene-video': {
    title: 'Create a short silent MP4 from a written scene or portrait',
    tips: ['Describe one continuous shot, one action and the camera movement. Use subtle motion to reduce facial drift.',
      'Choose subject matthew for a fresh opening portrait. To animate a specific image, see references.',
      'Inspect the opening, middle and final frames for face, hands, lighting and motion. Use presenter for lip sync.'],
    options: caps.sceneVideo,
    examples: [example(scene, ['video']), example({ ...scene, subject: 'matthew',
      prompt: 'Matthew sits by a café window and looks up with a slight smile. Static camera, soft daylight.' }, ['video', 'still'])],
  },
  references: {
    title: 'Reuse a Studio image or upload a photo',
    tips: ['Replace the placeholder with a completed gen_ ID that has files.image or files.still, or a media_ ID from the upload response.',
      'Use referenceImage for one photo. Omit subject. The separate reference field labels the job.',
      'A still uses the selected image instead of the default portraits. A video uses it as the opening frame. Match aspect ratios to avoid centre cropping.',
      'Upload only an authorised photo. It stays in the Studio media library and is accessible to Studio users.'],
    upload: { method: 'POST', endpoint: '/v1/media', body: 'Raw file bytes', contentTypes: ['image/jpeg', 'image/png', 'image/webp'],
      maxMegapixels: 50, maxMiB: 256, responseField: 'id' },
    examples: [
      example({ ...scene, referenceImage: 'REPLACE_WITH_IMAGE_ID', prompt: 'He glances up with a small smile. The camera stays still.' }, ['video']),
      example({ mode: 'image', worker: 'local', referenceImage: 'REPLACE_WITH_IMAGE_ID', aspectRatio: '16:9',
        prompt: 'Change the jumper to forest green. Keep the face, lighting and setting.' }, ['image']),
    ],
  },
  presenter: {
    title: 'Make a spoken presenter video locally or on RunPod',
    tips: ['The first example uses local processing. The second needs authorised RunPod processing. Narration runs locally in both cases.',
      'For a photographic set, check GET /v1/scenes for available scene and angle pairs. These use RunPod. Hands and props can stay still.',
      'Use a brief test take and check lip sync and framing before committing to a long script.'],
    examples: [
      example({ mode: 'video', worker: 'local', preset: 'matthew-business', text: audio.text, output: { camera: 'edited' } }, ['video']),
      example({ mode: 'video', videoWorker: 'runpod', voiceWorker: 'local', text: audio.text, camera: { style: 'cinematic' } }, ['video']),
    ],
  },
  recording: {
    title: 'Keep an approved voice recording for a new presenter video',
    tips: ['Check the intended completed job has canReuseRecording true. Read GET /v1/generations/{id}/recording-copy for the editable body.',
      'Replace the placeholder with that job ID. Leave out new text and voice options. This path can require paid RunPod video.',
      'Verify the saved WAV when an identical recording matters. Video audio is encoded separately.'],
    examples: [example({ recordingFrom: 'REPLACE_WITH_COMPLETED_JOB_ID', output: { camera: 'cinematic' } }, ['video'])],
  },
  production: {
    title: 'Combine sections into one timeline',
    tips: ['Upload approved media to /v1/media first. Use a duration for a title, graphic or spacer.',
      'Avatar sections need authorised RunPod video. See the full guide for overlays, transitions and section revisions.'],
    options: productionCapabilities,
    examples: [example({ title: 'Opening card', timeline: [{ id: 'intro', duration: 3,
      visual: { type: 'title', template: 'clean-intro', headline: 'The weekly update' } }] }, ['video', 'bundle'], '/v1/productions')],
  },
  meet: {
    title: 'Join and control a Google Meet call',
    options: { modes: meetModes, cameras: meetCameras, voice: 'ming-tuned', worker: 'local' },
    tips: [
      'Use a bearer token. GET /v1/meet/status checks availability. One call can run at a time. A Terminal call reports busy without an activeId.',
      'Only join with permission to attend as AI, record, transcribe and share with the specified workspace. There is no automatic announcement.',
      'POST /v1/meet/sessions with JSON. Try dryRun first to check format and occupancy without connecting. It does not verify admission or workspace access.',
      'For a real call remove dryRun, set consent to true and send a fresh Idempotency-Key. Retry only with the same key and unchanged body. Save the returned path.',
      'Silent is the default and locks speech off. Manual speaks only on say. Wake also answers when addressed as Fewzen. Both speaking modes use local Ming Tuned.',
      'Optional workspace selects an exact company or workspace ID and creates a private draft on admission. Omit workspace and title for local-only transcription. Audio and video stay local unless downloaded.',
      'Poll the session path every 3–5 seconds until connected, ended or failed. Check recording, sendingVideo, heardAudio, entries, savedEntries and draft. Captions can supply text when audio is silent.',
      'Check savedCharacters and lastSavedAt when the same speaker keeps talking. Corrections can update text without a new entry. lastTranscriptAt and lastSavedAt are Unix milliseconds. Keep the Meet tab visible for live captions.',
      'Append an action to the session path. Send a new Idempotency-Key for each say. Wait for speech to return to idle. HTTP 202 means accepted. Never repeat speech on a timeout with a fresh key.',
      'POST /end with {} to leave and finish saving. GET /transcript for lines and use the returned files paths for audio and video. Access lasts 30 minutes after close or until the service restarts.',
    ],
    join: { method: 'POST', endpoint: '/v1/meet/sessions',
      body: { url: 'https://meet.google.com/abc-defg-hij', mode: 'silent', camera: 'business', dryRun: true } },
    actions: { nod: {}, camera: { camera: 'studio' }, mode: { mode: 'manual' }, say: { text: 'Thanks for joining.' }, end: {} },
  },
  live: {
    title: 'Have a live conversation with Matthew',
    tips: [
      'Use a bearer token. GET /v1/live/status reports conversation availability, busy state and the dedicated speech GPU.',
      'Only with explicit approval for paid GPU time and transfer of the voice reference, POST /v1/live/enable with {"minutes":30}. Poll status until cloud.status is online. Never auto-renew.',
      'POST /v1/live/sessions with {"worker":"local"} or {"worker":"runpod"}. A reservation does not start compute, a microphone or a call.',
      'Open the returned joinUrl on the Studio Mac. Start conversation sends microphone audio to OpenAI and uses paid API time. RunPod receives reply text when selected. The avatar renders on the Mac.',
      'GET /v1/live/sessions/{id} returns waiting, connected or ended. POST /v1/live/sessions/{id}/end with {} to disconnect.',
      'GET /v1/live/sessions/{id}/transcript requires caller opt-in. Captions may include interrupted replies and expire 30 minutes after the call. Do not retry a 403.',
    ],
  },
  queue: {
    title: 'Monitor jobs, enable RunPod and recover safely',
    tips: ['Check /v1/health and /v1/queue. Check /v1/cloud before remote work. Respect paused jobs and other users.',
      'For job submissions send application/json and an Idempotency-Key. Save the returned id. HTTP 202 means accepted.',
      'Poll the job every 3–5 seconds with a bounded wait. Hybrid jobs can return to queued between stages.',
      'On timeout, check the original job. On 409 check state and key reuse. On 422 correct the request. Review failed jobs before retrying.',
      'For completed jobs resolve files paths against the Studio origin and verify the download. Fixed video can use files.presenter. Silent scenes have no audio track.'],
    runpod: {
      permission: 'Only with approval for a paid session and when GET /v1/cloud reports offline or expired. Queued jobs may start immediately once online.',
      method: 'POST', endpoint: '/v1/cloud/enable', auth: 'Bearer', contentType: 'application/json', body: { minutes: 30 },
      accessCheck: { body: { minutes: 30, dryRun: true }, expected: 'HTTP 200 confirms access. Check capacity.available and capacity.detail for current secure RTX 4090 stock within the rate limit. No GPU is reserved.' },
      troubleshooting: 'Use the Studio bearer token from a server-side HTTP client. Dashboard login cannot enable a GPU. Use the exact POST path, without a query or trailing slash.',
      limit: 'Up to 30 minutes including setup. Shuts down after five idle minutes. No automatic renewal.',
      poll: 'GET /v1/cloud after 202, 409 or a timeout. Wait for online. stopAt is Unix time in milliseconds. Do not repeat the launch automatically.',
    },
    states: ['queued', 'running', 'paused', 'cancelling', 'completed', 'failed', 'cancelled'],
  },
}
export const topicNames = Object.keys(topics)
export function guide(topic) {
  if (topic !== undefined && !Object.hasOwn(topics, topic)) return null
  const common = { version: guideVersion, readOnly: true, links, rules }
  if (topic !== undefined) return { ...common, topic, ...topics[topic] }
  return {
    ...common, name: 'Fewzen Generation Studio',
    quickstart: {
      request: topics.audio.examples[0],
      steps: [
        'Submit the sample body once to request a voice preview. HTTP 202 returns the job id.',
        'Replace {id} in poll with that id and GET the status every 3–5 seconds. Stop on completion, failure, cancellation or pause.',
        'When completed, download the WAV from files.audio or the ZIP from files.bundle using the same API origin.',
      ],
    },
    topics: topicNames.map(id => ({ id, title: topics[id].title, path: links.index + '/' + id })),
  }
}
