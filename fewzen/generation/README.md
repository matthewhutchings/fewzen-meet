# Fewzen generation studio

[AI agent guide](AI-GUIDE.md) · [Workflow index](http://127.0.0.1:8791/v1/guide) · [Live manual](http://127.0.0.1:8791/llms.txt) · [OpenAPI](http://127.0.0.1:8791/v1/openapi.json)

From the repository root, run `./Fewzen.command --generation` and open [Generation studio](http://127.0.0.1:8791/). Keep the process running. Stop with Ctrl+C. Start it again to resume interrupted work. Set `FEWZEN_GENERATION_PORT` to change the port.

This service uses Node's built-in HTTP server and SQLite, tested on Node 25 on macOS. It needs Node 22.13+ with node:sqlite, zip, FFmpeg and ffprobe. Install Ming with `bash fewzen/lab/setup-matthew.sh` and use the existing [film environments](../lab/README.md) for video. Script-only jobs using supplied lines require no models. Briefs use local Ollama with qwen3:8b and the saved catalogue in `.fewzen-avatar/films/pilot/catalogue.json` or an inline `source` catalogue. Review generated claims before publishing.

## Connect an AI assistant

For an HTTP client, start with `GET /v1/guide`. The response lists workflow IDs and links. Follow a topic such as [references](http://127.0.0.1:8791/v1/guide/references) or [scene-video](http://127.0.0.1:8791/v1/guide/scene-video) for examples and quality checks. Resolve paths against the same Studio origin. Use `GET /v1/guide/openapi.json` for the client schema. The complete operator schema at `GET /v1/openapi.json` also documents platform controls.

AI assistants and existing MCP integrations can use their HTTP client to read these endpoints. Fetch the index first, then follow only the links needed for the task. All guide endpoints are read-only and share Studio’s existing network and gateway access controls. The guide contains no job history or uploaded files.

```sh
curl -fsS http://127.0.0.1:8791/v1/guide
curl -fsS http://127.0.0.1:8791/v1/guide/audio
```

## Dashboard

Paste spoken text, give a brief or import a saved film script such as `.fewzen-avatar/matthew/homepage.json`. The JSON editor represents the complete request. Add `"mode": "audio"` to a saved script for a voice preview. A full render is the default. Use **Edit copy** to change a submitted request. The original job stays intact.

Matthew is the only voice for audio and video. Omit `voice` or use `"matthew"`. Other voice names return HTTP 422. The default local preset uses Business, Detail and Restrained. MuseTalk is excluded. Select **Voice, appearance & delivery** to change options. Under **Input**, switch from spoken text to JSON to direct each line. A combined review page needs both camera cuts and narration. All engines render only the requested cameras. Detail and Live share one face pass across views. Choosing a single camera saves the second composition and encode. Script, audio and video outputs include a ZIP. Unzip before opening review.html offline.

## Local photos of Matthew

Run `bash fewzen/generation/setup-images.sh` from the repository root on an Apple Silicon Mac with uv installed. The setup downloads the [FLUX.2 Klein 4B Q8 weights](https://huggingface.co/mflux-community/flux2-klein-4b-mflux-q8) and MFlux into the ignored `.fewzen-avatar/images` folder. Keep the two private references `Centered neutral studio portrait-4.png` and `Realistic three-quarter studio headshot-5.png` in `morematthew/`. The offline worker uses these photos by default. There is no RunPod or hosted image fallback.

Open [Still image](http://127.0.0.1:8791/?mode=image) or submit a prompt to the queue.

```sh
curl http://127.0.0.1:8791/v1/generations -H 'Content-Type: application/json' \
  -d '{"mode":"image","prompt":"A candid photograph of Matthew in a navy jumper at a café window.","aspectRatio":"4:5"}'
```

Poll `GET /v1/generations/{id}` for completion. Download the PNG at `files.image` or the preview at `files.thumbnail`. Add the same `seed` from `image.seed` to repeat a request. The supported formats are portrait 4:5, square 1:1, landscape 16:9 and vertical 9:16. Generated photos can vary in likeness. The job history and outputs use Studio’s existing access controls.

## Silent video from a scene description

Run `bash fewzen/generation/setup-scene-video.sh` from the repository root on an Apple Silicon Mac with uv, FFmpeg and FFprobe installed. Setup installs an isolated MLX environment and verifies the Metal CLI, FastWan 2.2 5B Q8, text encoder and VAE. The weights take about 11 GB. MLX processes the opening photo and decodes the video in small groups of frames. Use the image setup above as well for Matthew. The renderer follows the [FastWan three-step configuration](https://github.com/leejet/stable-diffusion.cpp/blob/master/docs/models/wan.md) and runs locally.

Open [Scene video](http://127.0.0.1:8791/?mode=scene-video) or use the queue API.

```sh
curl http://127.0.0.1:8791/v1/generations -H 'Content-Type: application/json' \
  -d '{"mode":"video","worker":"local","subject":"scene","prompt":"A red sailboat glides across a lake. The camera tracks the boat.","aspectRatio":"16:9","seconds":3}'
```

Use `subject: "matthew"` for a scene featuring Matthew. The same prompt drives an initial portrait and the motion pass. The default `"scene"` goes directly to FastWan. Keep the description to one short action. Use `text` for a spoken presenter video and `prompt` for a silent clip.

Poll `GET /v1/generations/{id}`. The finished job links to `files.video`, `files.thumbnail` and `files.bundle`, plus `files.still` for Matthew. The MP4 is 16 fps, 2–5 seconds, landscape (768 × 432), vertical (432 × 768) or square (576 × 576). The job records its seed in `sceneVideo.seed`. Review the face, hands and motion before use.

## Reuse an image or upload a photo

In **Still image** or **Scene video**, choose a **Reference image** or click **Upload photo**. **Animate image** on a finished image selects it and opens the video form. Selecting a file saves it immediately to Studio’s media library on this Mac. Anyone with Studio access can view uploaded images. The reference picker accepts a single JPEG, PNG or WebP up to 50 megapixels. Use a photo with the same aspect ratio as the video to avoid centre cropping.

For the API, set `referenceImage` to a completed Studio job ID with `files.image` or `files.still`. To supply your own picture, send its raw bytes to `POST /v1/media` and use the returned media ID instead. The separate `reference` field labels a job.

```sh
curl http://127.0.0.1:8791/v1/media -H 'Content-Type: image/jpeg' --data-binary @photo.jpg
# Replace MEDIA_ID with the returned id, or use an existing gen_… image ID.
curl http://127.0.0.1:8791/v1/generations -H 'Content-Type: application/json' \
  -d '{"mode":"video","referenceImage":"MEDIA_ID","prompt":"He looks up and smiles. The camera stays still.","seconds":3}'
```

For stills, the selected photo replaces the saved Matthew portraits. For video it sets the opening composition directly, skipping the still generator. Omit `subject` with a custom reference. The model may change details during motion. To place Matthew somewhere new, generate a still in the new setting first and animate the one you like.

## Choosing a worker

3D rendering is disabled in the API. Choose neural video on RunPod or Detail and Live on the Mac. All narration uses Ming 3.0 Tuned on the Mac.

The default for new plain video scripts is **Ming Tuned · RunPod video**. The other choice is **Local · Mac**. Both use the same history, batches, progress, cancellation, retries, scheduling and downloads. Keep this Mac awake and Generation Studio running for dispatch, file collection and idle shutdown. The cloud queue has one GPU slot independent of the Mac workers. A queued cloud job never starts a paid GPU or switches to local automatically.

On the Mac, open [Generation studio](http://127.0.0.1:8791/) and press **Start GPU**. Choose 30, 60 or 120 minutes including setup. The launcher requires `RUNPOD_API_KEY` in the repository .env and the [RunPod assets](../runpod/README.md). It creates a dedicated queue pod, uploads the avatar assets and sends the prepared narration for animation. Live calls use a separate pod. Allow several minutes for startup. The GPU rate limit is $0.89/hour. Stop an idle GPU manually or let Studio terminate it after five idle minutes. An explicit `keepWarm: true` on the start request disables this idle timeout for that allocation only. RunPod's time limit can interrupt an active take. Start another session and retry to reuse finished takes.

The HTTPS gateway accepts `POST /v1/cloud/enable` with a Studio bearer token. Test access using `{"minutes":30,"dryRun":true}` for a free capacity check. Read `capacity.available` and `capacity.detail` in the HTTP 200 response. The check reserves nothing. Sending exactly `{"minutes":30}` as JSON authorises one paid queue session including setup, with the five-minute idle shutdown enabled. Check `GET /v1/cloud` after a 202, a 409 or a timeout. A second request cannot extend a running session. Treat the bearer token as permission to spend on GPU time.

The unauthenticated LAN API is for a trusted network only. LAN clients can use an allocated GPU. They cannot start or stop it. The configurable controls remain loopback-only and are blocked by the gateway. They accept JSON POST /v1/cloud/start with `{"hours":0.5}` or /v1/cloud/stop with `{}`. Keep .fewzen-avatar/cloud-queue private.

```sh
curl http://127.0.0.1:8791/v1/generations -H 'Content-Type: application/json' \
  -d '{"text":"Welcome to Fewzen."}'
```

### Mac narration and RunPod neural video

A plain video request prepares speech immediately on the Mac, even when RunPod is offline. The worker sends 16 kHz mono audio for animation and retains the full-rate master here. Once the 640px square performance returns, the Mac composites the final 1920×1080 video at 30 fps. The GPU can work on the next take during composition. Audio-only and script-only requests default to the Mac. Explicit Mac presets and rig options keep the local renderer. For an entirely local job set `"worker":"local"` explicitly.

```json
{
  "videoWorker": "runpod",
  "voiceWorker": "local",
  "voice": {"generator":"ming-tuned","delivery":"conversational","takes":2,"mastering":"studio"},
  "camera": {"style":"cinematic","movement":"slow-push","tracking":true,"framing":"medium"},
  "background": {"type":"office"},
  "lines": [{"line":"Welcome to Fewzen.","pace":0.94,"pause":550}]
}
```

Use `language` with the existing local speech options. Hybrid accepts spoken lines, text or a brief. Long scripts use the local 3D script limits. The GPU receives up to 30 seconds at a time, favouring pauses. Each chunk generates a fresh portrait performance, so movement can change at a join. Completed takes survive retries. The original single narration track is used throughout the final export.

When local SyncNet weights are available, composition checks the first ten seconds. For a consistent 40–120 ms mouth lead with a successful 200 ms control check, it holds the first video frame for the measured delay. The audio track and timestamps stay unchanged. This checks overall alignment and cannot guarantee each syllable aligns.

Choose `camera.style` or `output.camera` from fixed, edited, both and cinematic. Edited cuts between framings at longer intervals between lines. Cinematic applies a slow push. Tracking stabilises the face in frame. Exact eye direction, poses, hands and expressions remain 3D controls. Set `output.background` to `transparent` for a large ProRes 4444 MOV, or use an uploaded `room` ID with an edited or cinematic view. Transparent exports cannot include HTML review.

### Reuse a completed recording

Click **Copy to RunPod** on a completed card and review the JSON before submitting. This preserves the spoken audio, timestamps, title and camera mode. A fresh neural performance can differ from the original. The original remains unchanged. Existing hybrid portraits can be reframed on the Mac without another GPU render.

```json
{"recordingFrom":"gen_REPLACE_WITH_ID","output":{"camera":"cinematic"}}
```

Send that body to `POST /v1/generations`. Omit text and voice options when reusing a recording. Alternatively, `GET /v1/generations/{id}/recording-copy` returns a suggested body without queuing it. Retry resumes the same failed or cancelled job on its original worker.

### Archived recordings

Only Ming Tuned jobs can supply recordings for a new render. To use older material, submit the text with a new idempotency key. Previous outputs stay available for download. Older queued narrations pause on startup. Cloud speech requests and legacy voice selectors return HTTP 422.

## Queue performance

| Preset | Engine | Default output |
|---|---|---|
| `matthew-business` | Detail | 1080p, both cameras |

Use hybrid neural video for cinematic framing. For Detail and Live only, `output.encoder` can be `software` (x264, default) or `hardware` (Apple VideoToolbox H.264 at 12 Mbps). The hardware option requires compatible macOS hardware and FFmpeg support. It changes compression and file size. It does not accelerate face generation.

The queue samples host CPU, Apple GPU and free memory every two seconds. The API exposes `resources`, `workers`, per-stage `timings` in seconds, cache reuse and active render progress. Detail FPS and ETA cover the face pass. Estimates exclude packaging.

The queue keeps a local speech process warm for up to five minutes. The speech process reuses models for the same language and voice reference. Completed non-brief requests with the same render settings can reuse files within the server session. Changed scripts, camera settings or performance controls require a fresh render. Cancel and retry use the same job's checkpoints.

## Archived renderer

<details>
<summary>3D reference for offline development only</summary>

The API rejects 3D video requests, including the historical examples below. Only Ming Tuned recordings can be reused in neural videos.

Use **Matthew 3D** in the dashboard or send `"engine":"3d"`. The default preset for other requests is unchanged. Install the [3D lab](../three/README.md) on the renderer Mac. It uses Chrome with Metal and WebCodecs hardware H.264, FFmpeg and the local Business model. Clients only need HTTP access to the queue.

```sh
curl -sS http://127.0.0.1:8791/v1/generations -H 'Content-Type: application/json' \
  -d '{"preset":"matthew-3d","title":"Walkthrough","text":"Hello, I am Matthew. Welcome to Fewzen.","output":{"quality":"standard","camera":"edited"}}'
```

| output.quality | Output at 30 fps | Hair and shadows |
|---|---|---|
| preview | 1280 × 720 | Live |
| standard (default) | 1920 × 1080 | Live |
| cinematic | 1920 × 1080 | Cinematic |
| 4k | 3840 × 2160 | Cinematic |

The 3D model uses the Business portrait, its own mouth rig and built-in studio room. Keep the default mouth setting and omit uploaded rooms. Use `output.camera` of `edited` (subtle framing changes, default), `fixed`, `cinematic` or `both`. Both renders the edited and fixed passes. For 3D, omit `output.resolution` or supply the resolution matching the quality profile.

### Camera movement and transparency

```json
{
  "preset": "matthew-3d",
  "text": "Welcome to Fewzen.",
  "output": {
    "camera": "cinematic",
    "followCamera": true,
    "background": "transparent",
    "quality": "cinematic"
  }
}
```

The cinematic camera arcs around Matthew and gently moves closer. Only this camera accepts `followCamera`. It defaults to true. Set it to false to keep his original eyeline and natural gestures as the lens moves. Quality controls rendering detail independently.

Any 3D camera can use `background` set to `studio` (default MP4) or `transparent` (ProRes 4444 MOV with alpha). Transparent output requires a Mac with the VideoToolbox ProRes encoder and an alpha-aware editor. Allow extra disk space for the master and cached segments. Omit HTML review or set it to false.

Use `text` for automatic sentence and word splitting up to 200,000 characters and 2,000 resulting beats. Use `lines` to set exact pace, pauses, gestures and seeds within the 210-character per-beat limit. The request size limit of 512 KiB still applies, including batches. Long scripts should be supplied directly. Briefs rely on the existing short-script writer.

Poll `GET /v1/generations/{id}` for `progress`, `stage`, and, during rendering, `renderFps` and `etaSeconds`. ETA estimates outstanding animation work after the first new segment. Audio synthesis and packaging are separate stages. Download `files.video` or `files.bundle` when completed. Caption files estimate cue boundaries within each measured speech beat.

To stop work, POST to `/v1/generations/{id}/cancel`. After cancellation or failure, POST to `/v1/generations/{id}/retry` to reuse the same job's audio lines and verified 30-second video segments. Running jobs requeue on server restart. A fresh submission gets its own checkpoints. Successful stages release intermediate video data and successful jobs release speech checkpoints. The queue holds the 3D model for up to five idle minutes.

### Body and head position

Set `performance.pose` for a 3D take. The presenter preset turns the shoulders left while keeping the face forward and leaves space for graphics on the left.

```json
{
  "preset": "matthew-3d",
  "text": "Welcome to Fewzen.",
  "performance": {
    "pose": {"bodyYaw": -24, "headYaw": 0, "bodyPitch": 2, "bodyRoll": -2, "headRoll": -2, "x": 15}
  }
}
```

All fields default to zero. Both turns are measured from straight ahead. The pose stays constant under the speech gestures and camera tracking. Disable tracking for a fixed interview eyeline. The moving camera changes the apparent position slightly. Check headroom at the closest point of the shot.

| Field | Range | Positive direction |
| --- | --- | --- |
| bodyYaw, headYaw | ±30°, ±25° | Right on screen, with at most 30° between turns |
| bodyPitch, headPitch | ±5°, ±8° | Lean forward, chin down |
| bodyRoll, headRoll | ±5°, ±8° | Clockwise |
| x, y | −25 to 25%, −8 to 2% | Right and up as percentages of the fixed frame |

### 3D performance

In **Voice, appearance & delivery**, select **Matthew 3D** and choose a delivery style and emotion. For example, send this JSON to `POST /v1/generations`.

```json
{
  "preset": "matthew-3d",
  "performance": {
    "style": "conversational",
    "emotion": "automatic",
    "intensity": 0.72,
    "gestures": "natural",
    "headMovement": 0.78,
    "eyeContact": 0.84,
    "blink": "adaptive",
    "breathing": true,
    "posture": "standing",
    "hands": false,
    "motionClip": "none",
    "seed": 42
  },
  "lines": [
    {"line":"How does your team handle a new enquiry?", "cue":"question"},
    {"line":"We can start with one small change.", "cue":"assure"}
  ]
}
```

All performance fields are optional. The example shows their defaults. Choose `style` from professional, conversational, sales, educational, friendly, serious or energetic. Automatic emotion uses non-neutral line emotions, expression cues, punctuation and delivery style. To direct the entire take, set `emotion` to neutral, confidence, curiosity, concern, amusement, enthusiasm, reassurance, thoughtfulness, seriousness, surprise or empathy. Explicit line expressions and spoken emphasis can still move the face. With VoxCPM2, the emotion also directs speech. Pose, head movement, and eye contact only affect animation.

Use values between 0 and 1 for intensity, headMovement and eyeContact. Eye contact adjusts the extent of glances. Set gestures or blink to `off`, or breathing to false, to suppress automatic movement in that area. The unsigned 32-bit motion seed controls variations in posture, gaze and blinking independently of the voice seed. Find these choices in `GET /v1/capabilities` under style3d, emotion3d and performanceDefaults. A saved 3D script includes its performance settings.

### Directing body language

Select **Production · 3D 1080p** for the standard 30 fps version. The planner follows sentence boundaries and measured pauses within one take. It varies emphasis on consecutive questions and recognizes selected English phrases for warmth. Use explicit emotions for precise direction across languages.

- **Posture** accepts `standing` or `seated`. Seated shifts the torso forward and reduces sway in the same upper-body framing.
- **Movement reference** accepts a local name from `GET /v1/capabilities` under `motionClip`. The default `none` uses generated movement. Set `gestures` to `off` to suppress imported movement too.
- **Hand gestures** enables experimental articulated hands in rendered video. They can enter from the lower edge during emphasis. They are off by default.

</details>

## Languages

Set `language` at the top level or in `voice`. The nested setting wins. Send translated `text` or `lines` for exact wording. Use `brief` to have local Ollama draft in the requested language. Check the draft and preview audio before rendering video.

| Language | Code | Preset |
|---|---|---|
| English | `en` | `matthew-business` |
| Spanish | `es` | `matthew-spanish` |
| German | `de` | `matthew-german` |
| French | `fr` | `matthew-french` |

## Calling the service

The dashboard, API and files require no credentials. By default the service listens on 127.0.0.1. To share on a trusted LAN, put the Mac's private IPv4 address in `.fewzen-avatar/generation/lan-address` and restart. Alternatively set `FEWZEN_GENERATION_LAN` for one launch. An empty value forces loopback only. The launcher prints the LAN URL when enabled. Update the address if DHCP changes it.

Every device on the selected subnet (at most a /24) can read scripts, download files, submit renders with your voice and manage the queue. HTTP is unencrypted. Avoid shared networks, proxies and port forwarding. Browser requests must originate from the same address and port as the dashboard. Scripts, worker logs, output files and SQLite queue stay in the ignored `.fewzen-avatar/generation/` directory. Files persist until manually removed.

```sh
base=http://127.0.0.1:8791  # On another device use the LAN URL printed at startup.
api() { curl --fail-with-body -sS "$@"; }
job=$(api "$base/v1/generations" -H 'Content-Type: application/json' \
  --data '{"title":"Welcome","text":"Welcome to Fewzen.","mode":"video"}')
id=$(printf '%s' "$job" | node -p 'JSON.parse(require("fs").readFileSync(0)).id')
api "$base/v1/generations/$id"
# Once completed, use the relative paths in files.
api "$base/v1/files/$id/download.zip" -o "$id.zip"
```

For the same result when retrying a submission, send a unique `Idempotency-Key` header of 1–128 letters, digits, dots, underscores or hyphens. Repeating that key with different content returns 409. Use a fresh key for a new generation.

```json
{
  "preset": "matthew-business",
  "title": "After the call",
  "reference": "meeting_12983",
  "priority": "normal",
  "avatar": {"portrait": "business", "engine": "detail", "mouth": "restrained"},
  "voice": {"name": "matthew", "language": "en", "pronunciation": {"Fewzen": "Few-zen"}},
  "lines": [
    {"line": "Where does that promise go?", "cue": "question", "emotion": "curiosity", "expression": "thinking", "pace": 0.99, "pause": 1200},
    {"line": "You decide what gets sent.", "cue": "assure", "emotion": "confidence", "pause": 900}
  ],
  "output": {"camera": "both", "captions": true, "review": true}
}
```

For new narration, supply exactly one of `lines`, `text` and `brief`. Text splits on line breaks. Take A groups sentences within each paragraph. Other local styles split at sentence endings. Use lines for exact boundaries, 1–30 beats for Detail and Live, or up to 2,000 for 3D, each 1–210 characters. Pace is 0.8–1.2 and pause is 160–2400 ms. A Matthew voice seed is an optional unsigned 32-bit integer. Supply text or lines in the target language. A brief requests a new script in that language. Use a saved script's service references with its source catalogue. Nested avatar and voice settings take precedence over flat script fields, then the preset. Detail and Live output 1080p30.

| Endpoint under /v1 | Purpose |
|---|---|
| GET /openapi.json, /capabilities, /presets, /avatars, /voices | Discover the request schema, choices and limits |
| POST /generations | Submit a job and get a 202 response with its ID |
| POST /batches | Submit an atomic batch as `{"jobs":[...]}` with up to 50 requests |
| GET /queue, /generations | List jobs, progress and ready queue positions |
| GET /events | Subscribe to queue snapshots as server-sent events |
| GET /health | Check the queue process and whether a worker is busy |
| POST /queue/pause or /queue/resume | Stop or resume dispatch after the current job |
| GET /generations/{id} or /generations/{id}/input | Inspect status and files or fetch the original request |
| POST /generations/{id}/pause, /resume, /promote | Hold, release or move a waiting job first |
| POST /generations/{id}/cancel or /retry | Stop a job or retry a failed or cancelled job |
| POST /generations/{id}/regenerate | Create a copy with top-level overrides. Nested objects replace whole objects |
| POST /assets | Upload raw JPEG or PNG bytes using the matching Content-Type, up to 10 MiB and 8192 px per side. Pass the returned ID as room |
| GET /files/{id}/{name} | Fetch an artifact listed in files. Byte ranges are supported |

One video per renderer runs at a time. During editing or packaging, the queue can start one additional job to prepare its script and narration if CPU is below 75%, GPU is below 70% and at least 5 GB is free. If GPU readings are unavailable, dispatch stays serial. Pausing stops new dispatch. Already active work can finish. High priority runs first, then normal and low, oldest first within a priority. Set `scheduledAt` to an ISO timestamp including timezone for delayed dispatch. Progress is stage-based. Partial files are private. Retries resume at completed stage boundaries. Regeneration with unchanged supplied speech can reuse audio. Matching camera sources can also be reused for new output selections. A brief is drafted again on regeneration, so submit the completed script for exact wording.

## Optional notifications

Set `FEWZEN_GENERATION_WEBHOOK` to one approved HTTPS endpoint and `FEWZEN_WEBHOOK_SECRET` to a separate random secret of at least 32 characters before launch. A job must supply the same exact URL in `webhook`. Without this configuration notifications are disabled. The receiver gets a JSON POST containing `event` (generation.completed, generation.failed or generation.cancelled) and `generation` (job summary including title, reference and relative file paths). No file bytes are sent. Verify `X-Fewzen-Signature` against `sha256=` plus the hex HMAC-SHA256 of the raw body. Deduplicate by job ID, attempt and status. The service makes up to four delivery attempts. Downloads are limited to the configured local network.

Run tests with `node --test fewzen/generation/generation.test.mjs fewzen/lab/film.test.mjs`.

### Timeline productions

`POST /v1/productions` creates one continuous film from a `timeline` of up to 120
sections. Reads use `GET /v1/productions` and `GET /v1/productions/{id}`. The
response includes aggregate progress and a `segments` entry for each section.
Every production renders 1920 × 1080 at 30 fps.

Upload video, images and audio as raw request bytes with `POST /v1/media` and a
supported Content-Type. Set the optional URL-encoded `X-File-Name` header to keep
the original name. MP4, MOV, WebM, JPEG, PNG, WebP, GIF, MP3, WAV and M4A are
accepted up to 256 MiB. The response and `GET /v1/media` expose a `media_…` ID and
content URL. Uploaded assets live under `.fewzen-avatar/generation/assets/`.

| `visual.type` | Required controls | What renders |
| --- | --- | --- |
| `avatar` | `speech.text` | Local narration and RunPod neural video. Scene, angle, coverage, camera, framing, zoom and tracking follow the generation API. Delivery, takes, generator, mastering and language are available inside `speech`. |
| `title` | `duration`, `visual.headline` | Animated title or end card. Templates are `clean-intro`, `brand-card` and `end-card`; add `subheadline`, `logo`, `background`, `accent` and `textColor`. |
| `graphic` | `duration` and template fields | `stat` uses `value` and `label`. `bars` uses `items` with `label` and `value`. `cards` uses `items` with `title` and `text`. Add an optional `title` and `subtitle`. |
| `media` | `visual.asset` | An uploaded image or video. Control `fit` (`contain` or `cover`), `zoom` (1–2), `focus` (`x`/`y` from 0–1), `trimStart`, `trimEnd`, `volume` and `muted`. The source duration is used when `duration` is omitted. |
| `screen` | `visual.asset`, video | A screen recording with the same framing, zoom and audio controls. Add callout, text or image overlays for emphasis. |
| `spacer` | `duration` | A plain colour card using `visual.color`. |

Sections can include `transitionIn`: `cut`, `fade`, `fadeblack`, `slideleft`,
`wipeleft` or `circleopen`. Non-cut transitions run for 0.1–2 seconds and overlap
the adjoining sections. The first section starts with a cut.

Each section accepts up to 12 overlays. `lower-third` uses `title` and optional
`subtitle`. `text` uses `text` plus optional `size`, `color` and `background`.
`callout` uses `title` and `text`. `image` uses an uploaded `asset` and optional
`width` and `opacity`. Overlays support `position`, `at`, `duration` and `fade`.
Positions are `top-left`, `top-center`, `top-right`, `middle-left`, `center`,
`middle-right`, `bottom-left`, `bottom-center` and `bottom-right`.

`audio.music` takes an audio `asset`, `gain` in dB, `duck`, `loop` and
`fadeIn`/`fadeOut` seconds. Ducking lowers music while speech is present. Add up
to 30 `audio.effects`, each with `asset`, `at` in timeline seconds and `gain`.
Avatar speech uses the current warm Ming Tuned default unless `speech.mastering`
overrides it.

`thumbnail` can choose `sectionId` and `at` seconds inside that section. It
defaults to a frame near the start.

```json
{
  "title": "Fewzen introduction",
  "timeline": [
    {
      "id": "opening",
      "duration": 3,
      "visual": {"type":"title","template":"clean-intro","headline":"Meetings, remembered."}
    },
    {
      "id": "host",
      "visual": {"type":"avatar","scene":"podcast","angle":"host"},
      "speech": {"text":"Your meetings contain decisions, ideas and commitments. Fewzen remembers all of it."},
      "transitionIn": {"type":"fade","duration":0.3},
      "overlays": [{"type":"lower-third","title":"Matthew","subtitle":"Fewzen"}]
    },
    {
      "id": "facts",
      "duration": 4,
      "visual": {
        "type":"graphic",
        "template":"bars",
        "title":"One meeting, every outcome",
        "items": [
          {"label":"Decisions","value":8},
          {"label":"Actions","value":12}
        ]
      },
      "transitionIn": {"type":"slideleft","duration":0.3}
    }
  ]
}
```

Avatar sections become ordinary child generation jobs in the same queue. The
production waits until every child clip completes. The local composition worker
then renders title, graphic and media sections, applies overlays, joins the
timeline, mixes music and effects and writes the final files. Independent
normalized sections are cached by their content fingerprint under
`.fewzen-avatar/generation/section-cache/`.

Completed files include `video`, `audio`, `captions`, `vtt`, `thumbnail`,
`timeline`, one `section_<id>` clip per section and `bundle`. The resolved
`timeline.json` records exact starts, ends and cache reuse.

Create a revision with:

`POST /v1/productions/{id}/sections/{sectionId}/regenerate`

The body can replace `duration`, `visual`, `speech`, `transitionIn` or
`overlays`. Unchanged avatar sections reuse their completed child job. A changed
angle, camera or overlay with identical speech uses `recordingFrom` for the old
section, preserving the narration while rendering the new picture. The original
production stays intact. Production pause, resume, promote, cancel and retry
actions are at `POST /v1/productions/{id}/{action}`.

Timeline graphics require Pillow in the local audio environment. It is included
in `fewzen/lab/setup.sh`; an existing environment can install `pillow==13.0.0`.
The current renderer supports Matthew in the registered photographic scenes.
Walking, prop manipulation and other full-body actions still require named
avatar performances or an additional renderer adapter.

### Audio mastering

Use **Voice, appearance & delivery → Audio mastering** or send
`"voice": {"name": "matthew", "mastering": "studio"}` on audio or video jobs.
Take A defaults to `warm`, which adds body and softens the upper mids. Other local deliveries default to `standard`, the original mix. Studio trims low mids, adds
speech presence, dynamically softens sibilance and uses gentler compression.
All three target −18 LUFS and limit peaks. The mix applies to narration WAV, M4A and
video soundtracks. The separate voice.wav animation track is unchanged.

### Matthew delivery

Install the pinned Ming 3.0 0.5B model with `bash fewzen/lab/setup-matthew.sh` and restart the queue. The Mac uses FP32 to avoid mixed-precision errors on Metal. The benchmark used the same weights on a 4090 in BF16. Results may differ across devices. The only generator is `ming-tuned`. It uses Matthew clip 013, the matching transcript and speaker embedding, BASIC medium speed and conversational delivery. Write “um” where the speaker genuinely hesitates. A native hesitation cue goes to the model, preserving the original captions.

With `text`, related sentences share a take up to 210 characters. Automatic cuts allow 440 ms after questions, 320 ms after other sentences and 220 ms inside sentences. A new line requests a 650 ms pause. Use `lines` to set exact boundaries, seeds and timing.
Each additional take increases synthesis time. With 1–3 takes per line the queue ranks
valid candidates by pace, dynamics, gaps and clipping. This is an acoustic estimate.
It cannot verify the script or guarantee a human preference. See timing.json for
selection.seed, scores and measured mid-line pauses in seconds relative to reply.
To reuse one take, set its line seed and use one take with the same text and direction.

### Greeting checks

For English Ming lines starting with “Hi”, “Hello” or “Hey” followed by a word,
the queue runs local Whisper on the first four seconds after pacing. It compares
the greeting and next word before animation. It tolerates small spelling differences.
If all requested takes fail, it tries up to two extra seeds, even on single-take
jobs. If none pass, the job stops before video rendering. The check requires the
offline Whisper model and Python environment installed by `fewzen/avatar/setup.sh`.
No recording leaves the machine. Unusual names can be misheard. The check does
not assess the rest of the script or detect every kind of audio noise.

For successful checked lines, timing.json includes `selection.greetingVerified`,
`selection.seed` and `selection.rejectedGreetings` (rejected seeds). Regenerating
an earlier, unchecked job re-evaluates the cached voice takes.

### Chat on the queue GPU

Use the private `.fewzen-avatar/cloud-queue/deepseek.env` file for the HTTPS URL, bearer key, model and Mac loopback URL. The filename is retained for existing clients. Keep these settings separate from OpenAI credentials. New queue pods refresh the HTTPS URL and reuse the key. Use the HTTPS URL from other machines.

The direct endpoint and the Mac relay at `http://127.0.0.1:8791/v1` support authenticated `GET /models` and `POST /chat/completions`. The worker lists each model once its weights are verified. It serves one text request at a time. Both models use Q4_K_M weights.

| Model | Use | Behavior |
| --- | --- | --- |
| `qwen3-coder` | Default for coding | Qwen3-Coder-30B-A3B-Instruct uses 39 GPU layers to leave room for the resident video engine. It streams text. |
| `qwen3-14b` | Tasks that need native thinking | Qwen3-14B starts in thinking mode. The worker withholds intermediate text and releases the final answer after thinking finishes. The output budget includes thinking tokens. |

Switching models unloads the previous model and loads the selected one. Allow time for the first request after a switch. A video job can interrupt GPU inference after 15 seconds. New direct Chat Completions requests during rendering use CPU. The Codex bridge checks the video queue before each inference, sends keepalives while waiting and retries interrupted inference up to twice. It discards partial model output before retrying. It does not replay shell calls. Waiting for a busy worker stops after 30 minutes or at the pod deadline, whichever comes first. Retry interrupted or busy requests when the worker is free. The worker limits each inference to 15 minutes, and the pod timer still applies. A high effort task may make several requests. Requests do not extend the rental.

### Codex on this Mac

Use `http://127.0.0.1:8792/v1` with `wire_api = "responses"` and the same bearer key. The remote provider reads it from `deepseek.env` using command authentication. The loopback bridge follows the current pod automatically. Its model catalog is available even when the GPU is offline. Generating a response needs a running queue pod. On this endpoint, legacy `deepseek-r1` and built-in `gpt-*` labels select `qwen3-coder`. Choose `qwen3-14b` explicitly for native thinking.

Select a model and effort in Codex or run a single task with these options.

```sh
codex -m qwen3-coder -c 'model_reasoning_effort="high"'
codex -m qwen3-14b -c 'model_reasoning_effort="xhigh"'
```

For direct Responses requests, set `"reasoning": {"effort":"high"}`. The Mac bridge applies these workflow settings. They do not turn on native thinking in the coding model. The direct Chat Completions route does not run the extra passes.

| Effort | Shell calls per user turn | Output cap per inference | Extra steps |
| --- | ---: | ---: | --- |
| Low | 12 | 4,096 | Quick response |
| Medium (default) | 24 | 8,192 | Inspect, implement and test |
| High | 40 | 8,192 | Initial plan when shell tools are available, then one evidence review before the final answer |
| Extra High (`xhigh`) | 60 | 8,192 | High plus a second review for missed requirements and edge cases |

The same selected model performs the reviews. Planning and review have no shell access. If a pass returns a command or malformed response, the bridge discards it and records the phase in `metadata.skipped_passes`. A failed plan leaves the original request intact. A failed review preserves the last valid answer. They can check reported results against the transcript but cannot independently run tests. Check command output for important operations. The bridge reports effort, command limit, planning and review counts in response metadata. It omits token usage when a combined count is unavailable.

Each model has a 32,768-token context window shared by input and output. The worker reserves space for generation using the selected model's tokenizer, shortens long tool outputs, then drops older exchanges and older pairs of commands and results if necessary. It preserves system instructions and the current request. If these alone exceed the budget, split the task. Keep credentials out of prompts and command output because Codex sends that context to the pod.

The bridge exposes only Codex's `exec_command` tool, directly or through `functions.exec`. Codex controls the sandbox and approvals. A sandbox denial stops tool execution for the turn. Images and native MCP calls are unsupported. The bridge buffers each worker reply before emitting Responses events. The per-user LaunchAgent runs `node fewzen/generation/codex-bridge.mjs`. To reload after edits, run `launchctl kickstart -k gui/$(id -u)/com.fewzen.codex-deepseek`.
