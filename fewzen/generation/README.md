# Fewzen generation studio

From the repository root, run `./Fewzen.command --generation` and open [Generation studio](http://127.0.0.1:8791/). Keep the process running. Stop with Ctrl+C. Start it again to resume interrupted work. Set `FEWZEN_GENERATION_PORT` to change the port.

This service uses Node's built-in HTTP server and SQLite, tested on Node 25 on macOS. It needs Node 22.13+ with node:sqlite, zip, FFmpeg and ffprobe. Audio and video use the two existing [film environments](../lab/README.md). Script-only jobs using supplied lines require no models. English briefs use local Ollama with qwen3:8b and the saved catalogue in `.fewzen-avatar/films/pilot/catalogue.json` or an inline `source` catalogue. Review generated claims before publishing.

## Dashboard

Paste spoken text, give a brief or import a saved film script such as `.fewzen-avatar/matthew/homepage.json`. The JSON editor represents the complete request. Add `"mode": "audio"` to a saved script for a voice preview. A full render is the default. Use **Edit copy** to change a submitted request. The original job stays intact.

The default preset is Matthew, Business, Detail and Restrained. MuseTalk is excluded. Select **Voice, appearance & delivery** to change options. Under **Input**, switch from spoken text to JSON to direct each line. A combined review page needs both camera cuts and narration. Single-camera selections filter delivery files. The current renderer still produces both cuts internally. Script, audio and video outputs include a ZIP. Unzip before opening review.html offline.

## Calling the service

The service binds to IPv4 loopback only. Use on a trusted, single-user Mac. The browser obtains a same-origin session automatically. Local processes can also emulate the dashboard handshake, so this is not a security boundary against other users of the Mac. Do not expose it through a public proxy. The API key, scripts, worker logs, output files and SQLite queue stay in the ignored `.fewzen-avatar/generation/` directory. Files persist until manually removed. Allow space for both MP4s, temporary frames and the ZIP.

```sh
base=http://127.0.0.1:8791
key=$(cat .fewzen-avatar/generation/api.key)
api() { curl --fail-with-body -sS -H "Authorization: Bearer $key" "$@"; }
job=$(api "$base/v1/generations" -H 'Content-Type: application/json' \
  --data '{"title":"Welcome","text":"Welcome to Fewzen.","mode":"video"}')
id=$(printf '%s' "$job" | node -p 'JSON.parse(require("fs").readFileSync(0)).id')
api "$base/v1/generations/$id"
# Once completed, use the relative paths in files, with the same authentication.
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

Supply exactly one of `lines`, `text` and `brief`. Text splits on line breaks and sentence endings. Use lines for exact boundaries, 1–30 beats of 1–210 characters. Pace is 0.8–1.2 and pause is 160–2400 ms. A Matthew voice seed is an optional unsigned 32-bit integer. Spanish and Italian require Matthew and translated input. Use a saved script's service references with its source catalogue. Nested avatar and voice settings take precedence over flat script fields, then the preset. Only 1080p30 video is currently available.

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

One worker runs at a time. High priority runs first, then normal and low, oldest first within a priority. Set `scheduledAt` to an ISO timestamp including timezone for delayed dispatch. Progress is stage-based. Partial files are private. Retries resume at completed stage boundaries. Regeneration with unchanged supplied speech can reuse audio. Matching camera sources can also be reused for new output selections. A brief is drafted again on regeneration, so submit the completed script for exact wording.

## Optional notifications

Set `FEWZEN_GENERATION_WEBHOOK` to one approved HTTPS endpoint and `FEWZEN_WEBHOOK_SECRET` to a separate random secret of at least 32 characters before launch. A job must supply the same exact URL in `webhook`. Without this configuration notifications are disabled. The receiver gets a JSON POST containing `event` (generation.completed, generation.failed or generation.cancelled) and `generation` (job summary including title, reference and relative file paths). No file bytes or API key are sent. Verify `X-Fewzen-Signature` against `sha256=` plus the hex HMAC-SHA256 of the raw body. Deduplicate by job ID, attempt and status. The service makes up to four delivery attempts. A remote receiver cannot download from loopback directly.

Run tests with `node --test fewzen/generation/generation.test.mjs fewzen/lab/film.test.mjs`.
