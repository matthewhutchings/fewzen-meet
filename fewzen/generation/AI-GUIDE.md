# Fewzen Studio API guide

Create scripts, narration, images, short silent clips and spoken presenter videos. Start with `GET /v1/guide` and follow a topic’s `path` for examples. For example, `GET /v1/guide/references` explains how to reuse a generated image or upload a photo. Reading the guide creates no jobs.

## 1. Make your first request

Use the API base URL and credentials supplied to you. All paths are relative to that origin. For authenticated requests, send `Authorization: Bearer <your token>` in the headers. Keep credentials out of request bodies, prompts and shared logs.

This example requests an audio preview. Replace the key for each new job.

```http
POST /v1/generations
Content-Type: application/json
Idempotency-Key: welcome-audio-001

{"mode":"audio","worker":"local","text":"Hi Alex. Got a minute?"}
```

1. A successful submission returns HTTP 202 with a job `id`. Save the ID. Your file is still being prepared.
2. Call `GET /v1/generations/{id}` every 3–5 seconds. Stop polling when the job completes, fails or is cancelled. Respect a paused job.
3. When `status` is `completed`, download the WAV using the exact path in `files.audio`. Use `files.bundle` to retrieve the ZIP.

For supported field values read `GET /v1/capabilities`. For the caller-facing OpenAPI schema use `GET /v1/guide/openapi.json`. This manual is available at `GET /llms.txt` and `GET /v1/guide.md`.

## 2. Choose your output

| User intent | Fields to use | Result |
|---|---|---|
| Spoken presenter video | `"videoWorker":"runpod","voiceWorker":"local"` | Local narration and cloud video |
| Same words and identical recording | `"recordingFrom":"<completed ID>"` | Reuse WAV and timings, render or reframe the portrait |
| No cloud processing | `"worker":"local"` | Local video with the Business Detail preset |
| Off-camera presentation | `"scene":"interview","angle":"profile"` | Neural video with an angled portrait |
| Voice only | `"mode":"audio","worker":"local"` | Local Ming Tuned WAV and M4A |
| Photo of Matthew | `"mode":"image","prompt":"…"` | Local FLUX.2 Klein PNG |
| Silent video from a description | `"mode":"video","prompt":"…","subject":"scene"` | Local FastWan MP4 |
| Prepare a script only | `"mode":"script","worker":"local"` | No video or voice synthesis |

**Voice.** Matthew uses Ming 3.0 Tuned. Omit the generator or use `ming-tuned`. To keep an approved take, follow section 4. Only recordings with `canReuseRecording: true` can be reused.

**Processing choice.** A plain presenter script defaults to RunPod. Cloud video can incur charges and sends avatar imagery and prepared audio for rendering. Use `"worker":"local"` for local-only processing. Photographic presenter scenes require cloud video. Stills and silent scene videos always use local processing.

## 3. Submit once

Send `POST /v1/generations` with `Content-Type: application/json`. For a still image, send `{"mode":"image","prompt":"A relaxed portrait of Matthew by a café window, wearing a navy jumper.","aspectRatio":"4:5"}`. Studio uses two saved Matthew portraits by default. Describe the scene in 1–1,200 characters. Optional fields are `worker` (local only), `aspectRatio` (4:5 by default, 1:1, 16:9 or 9:16), `seed` (0–4294967295), `priority`, `scheduledAt`, `title` and `reference`. The last field labels the job. Use a Studio ID for a reference image. Upload new photos separately as described below. Save `image.seed` to repeat a composition. Review the actual likeness before use.

For a silent scene use `{"mode":"video","subject":"matthew","prompt":"Matthew looks up from a newspaper by a café window and smiles.","seconds":3,"aspectRatio":"16:9"}`. Use `subject: "scene"` (the default) for general footage or `"matthew"` for the two local portrait references. Use plain visual directions, 1–1,200 characters. Choose an integer duration of 2–5 seconds and a shape of 16:9, 9:16 or 1:1. Optional fields are `worker` (local only), `seed`, `priority`, `scheduledAt`, `title` and `reference`. Fetch `files.video` when complete. Matthew clips also include the initial PNG in `files.still`. This mode has no narration, captions or lip sync.

For a still or silent video, set `referenceImage` to one completed `gen_…` job ID with `files.image` or `files.still`, or a `media_…` ID from `POST /v1/media` (raw JPEG, PNG or WebP body with matching Content-Type, up to 50 megapixels). Omit `subject`. An image job uses this photo instead of the two default portraits. Video uses it as the opening frame, centre cropped to the output shape. Use `reference` only for the client label. Uploaded photos remain available in Studio’s local media library.

For a new script, audio track or presenter video, choose one of `text`, `lines` or `brief`. To reuse a recording for video, send `recordingFrom` instead. Use only spoken words in narration. Keep stage directions in the control fields. Preserve names, spelling and approved wording.

**Prevent duplicates.** Before the first POST, save the exact JSON body and a unique `Idempotency-Key` for this logical submission. Use 1–128 letters, digits, dots, underscores or hyphens. After a timeout, repeat the identical request with the same key. Reusing a key with different input returns 409. A deliberate new version needs a new key. `reference` labels a job. Use the header for deduplication. The queue returns HTTP 202 and a job object. Save its `id` immediately.

### Photographic scenes

Read `GET /v1/scenes` and choose a row with `available:true`. Use its preview to check gaze, wardrobe, set and framing. Photographic presenter videos export at 1920 × 1080 and 30 fps. Hands and props may stay still.

| Scene | Default angle | Second angle |
|---|---|---|
| podcast | host | direct |
| executive | desk | conversation |
| interview | chair | profile |
| presenter | standing | close |
| studio | main | — |
| casual | main | — |

For one shot, POST `{"scene":"interview","angle":"chair","text":"Welcome to Fewzen."}` to `/v1/generations`. Omit `scene` for the default Business portrait.

For angles with `upperBody:true`, choose `"coverage":"upper-body"` for more shoulder and torso movement or `"coverage":"face"` for facial detail. Both keep the same framing. Presenter standing and Executive desk default to upper-body coverage. Interview chair defaults to face coverage.

For automatic angles use `{"scene":"podcast","camera":{"mode":"multi","angles":["host","direct"],"cuts":"automatic","style":"cinematic"},"text":"I used to spend longer writing up a meeting than I spent in it. Now I just ask Fewzen."}`. Omit top-level `angle` in multi mode. The angle order defaults to the table above. Under five seconds only the first angle plays. Longer scripts alternate at line breaks or quieter speech, with one continuous soundtrack. Each cut adds rendering time. `files.shots` gives start and exclusive end frames on the 25 fps source clock. Fixed and cinematic framing apply within each angle. For an uninterrupted fixed shot use a single angle and `camera.style="fixed"`.

Use `recordingFrom` in place of `text` to keep a saved voice take. Changing the scene or angle order requires a new render. Reframing a retained identical performance can reuse the portrait. Omit `room`, `background`, `output.background`, tracking and pose controls. Framing defaults to wide for scenes.

### Presenter video with directed speech

```json
{
  "title": "Christmas greeting",
  "reference": "greeting-example-v1",
  "videoWorker": "runpod",
  "voiceWorker": "local",
  "language": "en",
  "voice": {
    "generator": "ming-tuned",
    "delivery": "conversational",
    "takes": 2,
    "mastering": "studio"
  },
  "camera": {"style":"cinematic","movement":"slow-push","framing":"medium","tracking":true},
  "output": {"resolution":"1080p","fps":30,"audio":true,"captions":true},
  "lines": [
    {"line":"Hi Alex, I just wanted to wish you a happy Christmas.","pace":0.94,"pause":550,"expression":"smile"},
    {"line":"Thanks for everything this year.","pace":0.96,"pause":800}
  ]
}
```

### Timeline productions

Use `POST /v1/productions` when one finished film needs several kinds of section. The API returns a production ID. Avatar sections run as normal queued generations. Title, media, screen, graphic and spacer sections are composited locally once the avatar clips finish. Read `GET /v1/productions/{id}` for aggregate progress and each section's status. Files appear under `files` when completed.

```json
{
  "title": "Fewzen introduction",
  "timeline": [
    {
      "id": "opening",
      "duration": 2.5,
      "visual": {"type":"title","template":"clean-intro","headline":"Meetings, remembered."}
    },
    {
      "id": "host",
      "visual": {"type":"avatar","scene":"podcast","angle":"host","camera":{"style":"cinematic"}},
      "speech": {"text":"Your meetings contain decisions and commitments. Fewzen remembers all of it."},
      "transitionIn": {"type":"fade","duration":0.3},
      "overlays": [{"type":"lower-third","title":"Matthew","subtitle":"Fewzen"}]
    },
    {
      "id": "facts",
      "duration": 3,
      "visual": {"type":"graphic","template":"bars","title":"One meeting","items":[{"label":"Actions","value":8}]},
      "transitionIn": {"type":"slideleft","duration":0.3}
    }
  ],
  "thumbnail": {"sectionId":"facts","at":0.5}
}
```

- **Upload first.** Send raw bytes to `POST /v1/media` with the media Content-Type and optional URL-encoded `X-File-Name`. Supported inputs are MP4, MOV, WebM, JPEG, PNG, WebP, GIF, MP3, WAV and M4A, up to 256 MiB. The response contains the `media_…` ID for `visual.asset`, overlays, logo, music or sound effects. Read `GET /v1/media` to reuse existing uploads.
- **Sections.** `avatar` requires `speech.text` and uses local speech with RunPod neural video. It accepts `scene`, `angle`, `coverage`, `camera`, `framing`, `zoom` and `tracking` from the normal avatar controls. `speech` also accepts `delivery`, `takes`, `generator`, `mastering`, `language` and `pronunciation`. Masters render at 1920 × 1080 and 30 fps.
- **Visual-only sections.** `title` supports `clean-intro`, `brand-card` and `end-card` with a headline, optional subheadline and logo. `graphic` supports `stat`, `bars` and `cards`. `spacer` is a plain colour. These require `duration`. `media` and `screen` use an uploaded image or video with `fit`, `zoom`, `focus`, `trimStart`, `trimEnd`, `volume` and `muted`. A screen section requires video.
- **Design and sound.** Add `lower-third`, `text`, `callout` or `image` overlays to a section, with optional `at`, `duration` and `fade`. Transitions are `cut`, `fade`, `fadeblack`, `slideleft`, `wipeleft` and `circleopen`, with 0.1–2 seconds for non-cuts. The first section starts with a cut. Global `audio.music` supports gain, looping, fades and speech ducking. `audio.effects` places uploaded sounds at absolute timeline seconds.
- **Revise efficiently.** `POST /v1/productions/{id}/sections/{sectionId}/regenerate` accepts replacement `duration`, `visual`, `speech`, `transitionIn` or `overlays`. It creates a new production and reuses unchanged avatar clips. A changed angle or overlay keeps the previous take when the speech is unchanged, so only the video work repeats. The original production remains available.
- **Outputs.** Completed productions publish `video`, `audio`, `captions`, `vtt`, `thumbnail`, `timeline`, individual `section_<id>` clips and `bundle`. Download them with `GET /v1/files/{id}/{file}`.
- **Limits.** Presenter scenes use the available Matthew portraits. For walking, gestures or prop handling that must match exact timing, supply a recorded media clip. Use a new production when changing global format or music.

### Voice preview in another language

```json
{
  "title": "Spanish voice preview",
  "worker": "local",
  "mode": "audio",
  "language": "es",
  "voice": {"generator":"ming-tuned","mastering":"studio"},
  "text": "Hola. Gracias por tu tiempo."
}
```

### Local Detail video

```json
{"worker":"local","preset":"matthew-business","text":"Welcome to Fewzen.","output":{"camera":"edited"}}
```


### Local Ming narration with RunPod video

```json
{
  "worker": "runpod",
  "voiceWorker": "local",
  "profile": "wide",
  "framing": "medium",
  "text": "Welcome to Fewzen."
}
```

### Download a result in JavaScript

Call this function with the original API base URL, your request headers and the job ID. It returns the audio as a Blob, or the last known status if the job needs more time.

```js
async function getAudio(base, headers, id) {
  const url = new URL('/v1/generations/' + encodeURIComponent(id), base)
  for (let attempt = 0; attempt < 30; attempt++) {
    const response = await fetch(url, { headers })
    if (!response.ok) throw Error('Status request failed ' + response.status)
    const job = await response.json()
    if (job.status === 'completed') {
      if (!job.files.audio) throw Error('No audio file on this job')
      const file = new URL(job.files.audio, base)
      if (file.origin !== url.origin) throw Error('Unexpected file origin')
      const result = await fetch(file, { headers, redirect: 'error' })
      if (!result.ok) throw Error('Download failed ' + result.status)
      return result.blob()
    }
    if (['paused', 'failed', 'cancelled'].includes(job.status) || attempt === 29)
      return { id, status: job.status, error: job.error }
    await new Promise(resolve => setTimeout(resolve, 4000))
  }
}
```

## 4. Rerender without changing the voice

1. Find the original job ID. If needed, match your job by `reference`, title or time in `GET /v1/queue`. Read `GET /v1/generations/{id}/input` to check the wording.
2. Choose the approved completed job with `canReuseRecording: true`. Ask which version to use if multiple different recordings still match. A fixed camera export may be under `files.presenter`.
3. Fetch `GET /v1/generations/{id}/recording-copy`. This returns an editable request and does not enqueue anything. Check the original ID, title, reference and camera. If changing the camera, edit `output.camera` or remove it and supply a top-level `camera` object. Remove `output.review` unless using both views with audio and an opaque background.
4. Submit that body to `POST /v1/generations` with a new key. Alternatively send the minimal request below after replacing the placeholder. Do not add text, lines, brief, voice, language, pronunciation or source. The original stays intact. Exact preservation applies to the saved WAV. Video audio is encoded separately.

```json
{
  "recordingFrom": "REPLACE_WITH_COMPLETED_JOB_ID",
  "title": "Christmas greeting • neural version",
  "output": {"camera":"cinematic","captions":true}
}
```

Reframing an existing performance may reuse it. A different script or name requires fresh narration. A media upload cannot replace the saved recording ID.

## 5. Track progress

Poll `GET /v1/generations/{id}` every 3–5 seconds with a bounded wait. For multiple jobs use `GET /v1/queue` or stream `GET /v1/events` as server-sent events. Each data event is a full queue snapshot. Ignore heartbeat comments. Never treat an HTTP 202, an empty worker count or a progress percentage as proof of completion.

| State | Agent action |
|---|---|
| `queued` | Inspect `phase`, `stage`, `scheduledAt`, `position`, global `paused` and cloud readiness. Keep the ID. |
| `running` | Report stage and progress. ETA and render FPS are optional. |
| `paused` | Respect the hold. Resume only when requested. |
| `cancelling` | Wait for the final state before retrying. |
| `completed` | Verify the requested files and return the relevant links. |
| `failed` or `cancelled` | Inspect the error and decide whether to retry or create a corrected copy. |

Hybrid jobs pass through `voice`, `gpu` and `compose`. They can return to `queued` between phases. GPU work can finish before composition and packaging. Report a pending job with its ID and reason if the caller's time budget expires. Do not submit another job because a phase is slow.

### Enable RunPod on demand

Check `GET /v1/cloud` first. Keep the original job ID if the renderer is starting or busy. Submitting a job never starts a paid session.

To check access **without spending money**, send `POST /v1/cloud/enable` with `{"minutes":30,"dryRun":true}`, the Studio bearer token and JSON content type. HTTP 200 with `dryRun: true` confirms the gateway accepted your credentials and Studio validated the request. Studio checks secure RTX 4090 availability at up to $0.89 per hour in Romania and Iceland. Read `capacity.available` and `capacity.detail`. A failed check also returns HTTP 200 with `available: false`. The check does not reserve a GPU. Stock can change before launch.

Use the exact path with no trailing slash or query string. HTTP 401 means authentication failed. For HTTP 403 check that you are using a server-side HTTP client with the Studio bearer token. Dashboard login cannot enable paid compute. HTTP 405 means the method must be POST.

Only when the status is `offline` or `expired` and you have approval for a **paid session**, send the following request once. Pending cloud jobs can begin as soon as the GPU is ready.

```http
POST /v1/cloud/enable
Authorization: Bearer <your token>
Content-Type: application/json

{"minutes":30}
```

The only accepted duration is 30 minutes including setup. The session ends early after five idle minutes. There is no automatic renewal. The deadline can interrupt a running job.

HTTP 202 means startup was requested. HTTP 409 means a session already exists or a change is underway. Neither a duplicate request nor a new job extends the deadline. After either response or a timeout, poll `GET /v1/cloud` for `status: "online"`. Read `stopAt` as Unix milliseconds when available. If startup fails, report the error and avoid automatic retries.

## 6. Retrieve and verify files

The `files` object maps names to relative paths. Resolve them against the same origin, for example `new URL(job.files.bundle, base)`. Do not prepend another `/v1` or invent filenames.

| Requested deliverable | Response fields |
|---|---|
| Finished video | `files.video` for an edited or cinematic cut, `files.presenter` for fixed |
| Voice | `files.audio` for the narration WAV, `files.aac` for M4A when present |
| Still image | `files.image` for the full PNG, `files.thumbnail` for the JPEG preview |
| Script and captions | `files.transcript`, `files.script`, `files.srt`, `files.vtt`, `files.timing` |
| Review or handoff | `files.review`, `files.thumbnail`, `files.bundle` for the ZIP |

Check HTTP 200 and a nonzero size using HEAD or GET. Test downloaded archives with `unzip -tq`. For video, use `ffprobe` to check dimensions, frame rate and duration. Expect audio for a spoken presenter and no audio track for a silent scene. Listen to the opening and names if asked to review speech. Check the mouth in motion before making a quality claim. For silent scenes review the beginning, middle and end for changes in identity, hands, sharpness and lighting. Report what you verified, the job ID, selected workers, duration, relevant files and ZIP. If files are missing, report the missing deliverable.

## 7. Options and limits

- **Speech.** Matthew uses Ming 3.0 Tuned, conversational delivery, medium speed and one take by default. Use 1–3 takes. Supply translated words for `es`, `fr` or `de`. English (`en`) was used in the voice test. A standalone “um” cues hesitation while the captions retain the written word.
- **Timing.** Keep related sentences in the same paragraph. The queue groups up to 210 characters per take with seed 217. Newlines add a 650 ms pause. Mastering defaults to `warm`. You can select `standard` or `studio` explicitly.
- **Lines.** Each `line` is one spoken beat, up to 210 characters. `pace` is 0.8–1.2, `pause` is 160–2400 milliseconds, `seed` is an unsigned 32-bit integer. Read valid `cue`, `emotion` and `expression` values from capabilities. Expressions cannot force a precise neural pose. Local Detail and Live accept up to 30 lines. Hybrid supports up to 2,000 beats or 200,000 input text characters, subject to the request size limit. Hybrid takes split at up to 30 seconds, preferring pauses. A visible change in motion is possible at a join.
- **Drafting.** Use `brief` instead of spoken text only when the caller wants a generated script. Use the default catalogue or provide an inline `source`. Review claims before using the draft.
- **Hybrid video.** The finished presenter video is 1080p30. Choose `camera.style` or `output.camera`, never both. Values are `fixed`, `edited`, `both` and `cinematic`. Edited cuts depend on available pauses. Cinematic applies a slow push. Face tracking stabilises framing. Use `framing` once, with `wide`, `medium` or `close`, or top-level numeric `zoom` from 1 to 1.3.
- **Background and review.** `"output":{"background":"transparent"}` requests a large ProRes MOV on hybrid video. Omit rooms and disable HTML review. For an opaque custom room, POST raw JPEG or PNG bytes to `/v1/assets` with the exact image MIME type, up to 10 MiB and 8192 pixels per dimension. Expect HTTP 201 with `id`. Pass that as `room` on a compatible edited hybrid job. HTML review requires both cameras, audio and an opaque background. `output.audio:false` suppresses separate audio downloads, it does not mute the video.
- **Batch and scheduling.** POST `/v1/batches` with 1–50 generation bodies under `jobs`. One invalid item rejects the batch. Use one idempotency key for the batch and track each returned `jobs[].id`. JSON is limited to 512 KiB including the entire batch. Use `priority` of `low`, `normal` or `high`. Supply `scheduledAt` as an ISO timestamp with a timezone.

### Batch example for script review

```json
{
  "jobs": [
    {"worker":"local","mode":"script","reference":"intro-en","text":"Welcome to Fewzen."},
    {"worker":"local","mode":"script","reference":"intro-es","language":"es","text":"Te damos la bienvenida a Fewzen."}
  ]
}
```

## 8. Recovery and control

Use `POST /v1/generations/{id}/{action}` with `{}` unless supplying overrides.

| Action | Use |
|---|---|
| `pause`, `resume` | Hold a queued job or release a paused one |
| `promote` | Move a queued job to the front |
| `cancel` | Stop a queued, paused or running job. Wait for cancellation. |
| `retry` | Resume a failed or cancelled job under the same ID with its original settings and checkpoints |
| `regenerate` | Create a new job with top-level overrides. Nested objects replace whole objects. Inspect original input first, especially webhooks. Use a new idempotency key. |

To receive notifications, supply an approved HTTPS `webhook` for supported job types. Otherwise poll the job by ID.

Read the response’s `error` field before retrying.

| HTTP status | What to do |
|---|---|
| 400 | Check JSON syntax. |
| 401 or 403 | Check your credentials and access to the requested endpoint. |
| 404 | Check the job ID, reference or file path. |
| 409 | Check the current job state and whether you reused a key with different input. |
| 413 or 415 | Reduce the payload or correct its Content-Type. |
| 422 | Check field combinations and limits in the selected workflow. |
| 5xx or connection failure | Check the job first. If the submission outcome is unknown, retry with the original key and identical body. |

For unresolved issues share the job ID, stage and error with support. Omit credentials, private scripts and unrelated account data.

## 9. Have a live conversation

Use the Studio bearer token. Check `GET /v1/live/status` for `enabled`, `busy` and `cloud.status`. A caller joins on the Studio Mac. Matthew uses Ming Tuned and the live 3D avatar.

1. Choose `local` for speech on the Mac. For faster streaming, choose `runpod`. Only with explicit approval for paid GPU time and transfer of the voice clip and reference transcript, send `POST /v1/live/enable` with `{"minutes":30}` as JSON. This is a separate worker from video generation. Poll status until `cloud.status` is `online`. After a timeout or 409, check status before doing anything else.
2. Send `POST /v1/live/sessions` with `{"worker":"local"}` or `{"worker":"runpod"}`. HTTP 201 returns a private `joinUrl` and `id`. Keep both private. A reservation never starts a GPU or microphone.
3. Open the URL on the Studio Mac. The caller starts the paid conversation and grants microphone access. OpenAI receives microphone audio and supplies text replies. RunPod receives reply text if selected. Recording, workspace access and API transcript sharing are separate opt-ins. Get everyone’s consent before enabling them.
4. Read `GET /v1/live/sessions/{id}` for `waiting`, `connected` or `ended`. The session lasts at most 30 minutes and respects the GPU deadline. `stopAt` uses Unix milliseconds.
5. End with `POST /v1/live/sessions/{id}/end` and `{}`. The live GPU shuts down after five idle minutes or at its deadline, including setup. No automatic renewal.
6. With the caller’s permission, `GET /v1/live/sessions/{id}/transcript` returns temporary captions. They can contain interrupted replies. A 403 means sharing is off. Session data expires 30 minutes after the call or when the service restarts.

## 10. Join Google Meet

Use the Studio bearer token. Only join when authorised to participate as AI, record and transcribe. Confirm permission to sync the transcript before specifying a workspace. Inform participants before calling the API. The joiner makes no automatic announcement.

Check `GET /v1/meet/status`. A busy Mac can have one API call, identified by `activeId`, or a separate Terminal call that the API cannot control. To validate the request and check occupancy without joining, use the following example.

```http
POST /v1/meet/sessions
Content-Type: application/json
Idempotency-Key: unique-call-key

{"url":"https://meet.google.com/abc-defg-hij","mode":"silent","camera":"business","dryRun":true}
```

Replace the link, remove `dryRun` and include `"consent":true` to actually join. Use a new key per call. A dry run checks format and occupancy only. To create a private Fewzen draft on admission, add `workspace` (exact company name or workspace UUID) and optionally `title`. Omit both for local-only capture. New transcript entries sync about every five seconds. Audio and video stay on the Mac unless downloaded.

| Mode | Behaviour |
|---|---|
| `silent` (default) | Locks out all speech. Portraits blink and nod intermittently when speech is detected. |
| `manual` | Speaks only when you submit a line. |
| `wake` | Also responds to speech addressed to “Fewzen”. Automatic transcription can mishear the wake word. |

Both speaking modes use local Ming Tuned. No GPU rental or external rendering is required. The portrait uses listening and nodding clips, without speech lip sync.

Save the returned `path`. Poll it every 3–5 seconds. HTTP 202 acknowledges a request. Wait for `connected` before giving commands. Check `recording`, `sendingVideo`, `heardAudio`, `entries`, `sync`, `savedEntries` and `draft` separately. Audio can be silent even when captions provide text. Review entries before relying on them.

Keep the Meet tab visible for caption updates. Compare `lastTranscriptAt` with `lastSavedAt` (Unix milliseconds) and check `savedCharacters`. A corrected caption can change the draft while the number of entries stays the same.

Append the following suffixes to the session path. Use JSON for every POST.

| Request | Body or result |
|---|---|
| POST `/say` | `{"text":"Thanks for joining."}` up to 210 characters on one line. Use a fresh Idempotency-Key per line and wait for `speech` to return to `idle`. |
| POST `/mode` | `{"mode":"manual"}` or `{"mode":"wake"}` between turns. Choosing `silent` locks speech off for the rest of the session. |
| POST `/camera` | `{"camera":"studio"}` or choose `business`, `relaxed` or `orb`. |
| POST `/nod` | `{}` for one nod with a portrait. |
| GET `/transcript` | Timestamped `lines`, including confirmed playback. |
| POST `/end` | `{}` to leave and finish saving. |
| GET `/audio` or `/video` | After the call, follow available `files` links for M4A or MP4. |

After a timeout check status first. Retry a join or speech request only with the original key and identical JSON while the session is retained. A 409 means the Mac or speaker is busy, the session is in the wrong state or the key was reused with different input. Wait for `ended` or `failed` and check the final sync and files. API access and retry keys expire 30 minutes after the session closes or when Studio restarts. Local recordings and saved Fewzen drafts remain.
