# Matthew V3 experiments

## Matthew Live

Run `node fewzen/v3/live.mjs` from the workspace root with Node 25, the existing Matthew 3D lab assets, Chrome and the dependencies in fewzen/three. Open [Matthew Live](http://127.0.0.1:8793/live). The LAN generation queue is independent.

- **Start conversation** uses the selected [OpenAI WebRTC API](https://developers.openai.com/api/docs/guides/voice-webrtc). The server reads OPENAI_API_KEY from its environment or the ignored root .env on each connection. Use a project with active API billing. Accept microphone access only when ready for a paid session. The server exchanges audio-only SDP. The browser sends the microphone to OpenAI, receives generated speech and renders Matthew locally. The camera and avatar video stay local. Cedar is the default built-in voice on both models. The Matthew option uses GPT-Realtime text output, then the local Qwen speech worker with the approved Matthew reference. The reference stays on this Mac. First use may take longer while the model loads. An incoming speech event stops queued local playback. Fewzen tools follow the approval level selected before the call.
- **Mute mic** silences input. **End** disconnects. GPT-Live requests graceful closure and waits up to five seconds for acknowledgment.

Run `node --test fewzen/v3/live.test.mjs fewzen/three/test.mjs` for the server and rig tests. Run `node fewzen/v3/smoke.mjs` for a keyless Chrome loopback that sends canvas video at 30 fps to a second local peer. First-frame timing begins after asset loading. Decoded frame rate and WebRTC drops/freezes measure local transport. They cannot establish cloud latency, interruptibility or meeting quality.

## Offline experiment

Requires the local Business source, the prepared FlashHead Mac environment and pinned weights, neural lab, SyncNet and the existing 11.4 second performance-v2 take. Run from the repository root. Use a fresh output folder under queue-review to keep old runs.

```sh
umask 077
base=.fewzen-avatar/three-test/queue-review
d="$base/matthew-v3"
mkdir -p "$d"
cp "$base/performance-v2/"{narration.wav,timing.json} "$d/"
ffmpeg -v error -y -i .fewzen-avatar/lab/business-source.png -vf crop=576:576:224:0 -frames:v 1 "$d/reference.png"
export HF_HUB_OFFLINE=1 TORCH_FORCE_WEIGHTS_ONLY_LOAD=1 PYTORCH_ENABLE_MPS_FALLBACK=1
.fewzen-avatar/flash-env/bin/python fewzen/v3/diffusion.py "$d"
.fewzen-avatar/env/bin/python fewzen/v3/portrait.py "$d" detail
.fewzen-avatar/env/bin/python fewzen/v3/portrait.py "$d" hybrid
.fewzen-avatar/env/bin/python fewzen/v3/compare.py "$d"
open "$d/review.html"
```

FlashHead Pro generates a whole square shot. Hybrid uses that shot as motion input, extracts per-frame 3D landmarks and relative expression changes, and resamples those controls before neural rendering. It does not train a new avatar. The 3D baseline uses its existing textures and clothing. Visual identity and acting should be judged separately from sync. metrics.json reports SyncNet offsets at 40 ms steps plus a positive 200 ms control. The grid crops each clip for display. Files stay under the ignored media directory.

## Local neural widescreen

To compare a completed single-take RunPod wide job with Metal on the same narration, set `JOB` to its generation ID. Use the exact portrait saved from the corresponding deployment. The following offline experiment uses the existing FlashHead environments and assets. It leaves the queue configuration alone.

```sh
set -eu
umask 077
d=$(mktemp -d .fewzen-avatar/wide.XXXXXXXX)
cp .fewzen-avatar/cloud-queue/portrait.jpg ".fewzen-avatar/generation/jobs/${JOB:?Set JOB first}/narration.wav" "$d/"
export HF_HUB_OFFLINE=1 TORCH_FORCE_WEIGHTS_ONLY_LOAD=1 PYTORCH_ENABLE_MPS_FALLBACK=1
.fewzen-avatar/flash-env/bin/python fewzen/v3/diffusion.py "$d" --wide-size 640
.fewzen-avatar/env/bin/python fewzen/runpod/wide.py "$d/diffusion.mp4" "$d/wide.mp4" --zoom 1.12
open "$d/wide.mp4"
```

Use 384, 512 or 640 for the square source. Adjust zoom to match the original job. Wide mode uses 33-frame blocks, five overlapping frames, four denoising steps, seed 9999 and the cloud colour correction. It splits large attention queries into smaller groups on Metal while keeping the entire key and value context. Random samples may differ between CUDA and Metal. The final pass uses the same office background, matte and interpolation to 1080p30 as the cloud worker. The default V3 experiment above continues to use its original crop and settings.

## Fewzen MCP

Set `FEWZEN_MCP_KEY` in the ignored root `.env` or the server environment and reload the page. **Connect Fewzen MCP** is enabled by default when configured. Untick it before starting a call to keep the call separate. The server connects directly to the fixed Fewzen endpoint, negotiates MCP, follows pagination and reads the guide for this connection. Expand **Fewzen tools** during the call to see which operations this key provides.

Ask Matthew to look up a project by name. GPT-Live uses a Responses delegation with GPT-6 Luna. Realtime uses function calling directly. Both search the current catalogue and retrieve schemas on demand. A voice session can request any discovered operation within the key's permissions. Tool results are sent to OpenAI and can be spoken aloud. Use the least privileged key suitable for the conversation and leave MCP off for calls with untrusted speakers. Workspace listings return summary fields and long results can be truncated.

Select **Session approval level** before starting each Fewzen call. The server fixes the selection for the connection. The page resets to **Review changes** after the call.

- **Review changes** runs verified reads immediately and prompts for changes.
- **PA · Routine actions** also allows `save_activity_note`, `save_task` (including replacement), `start_time_entry` and `stop_time_entry` automatically.
- **Hands-free · All actions** automatically runs any discovered operation allowed by the key, including email, deletion, permissions and newly added tools. Use only with trusted speakers. Voice recognition mistakes can trigger real changes.

For prompted actions review the exact tool name and arguments before choosing **Approve once**. Denying or ignoring the request prevents execution. Approval expires after one minute. The connection expires after one hour or when the call ends. When a write fails without a definitive result, verify the workspace before retrying. The meeting recorder and generation queue retain their own tool restrictions.

## Session history

Reload [Matthew Live](http://127.0.0.1:8793/live) after upgrading. **Save session on this Mac** starts checked for each new page. Uncheck it before starting to skip recording and session logging. Confirm everyone agrees before recording. The same setting applies to the local test. Use **End** and wait for the save indicator before closing the tab.

Open [Session history](http://127.0.0.1:8793/history) for replay, timestamped transcripts, provider captions, tools, approvals, usage and timing. Search the current tab or select a timestamp to seek. Each session lives in an owner-only folder under `.fewzen-avatar/live-history/<id>/`, outside Git. Files remain until manually removed. The local server binds to loopback. Other local software with access to that server or user account may read the history. The archive has no separate encryption.

- `source.webm` stores the avatar canvas and stereo audio. The microphone is on the left and Matthew's outgoing voice is on the right. No video from the user's camera is requested. `replay.webm` holds a seekable copy with mixed audio. Allow several GB per hour for both copies.
- `events.jsonl` includes relative times, tool details, connection and error events, model captions, periodic render stats and reported usage. Some sensitive fields are masked and large results are shortened. Recordings, transcripts and other fields can contain confidential information. Treat exports as private. Usage is not an invoice.
- `transcript.txt` and `transcript.json` are generated from the recorded audio by the existing offline English faster-whisper installation after the session ends. Corrections may be needed, especially for names and overlapping speech. Captions are provider events and may include text that was never played. Reply gaps are estimates from the transcribed audio.
- `session.json` tracks processing and completion. Media uploads in chunks, and unfinished sessions can be recovered on the next history request after a restart. Closing abruptly can lose the last chunks. The archive cannot recover earlier unrecorded calls.

Run `node --test fewzen/v3/*.test.mjs` to check storage and live integrations with isolated test data.
