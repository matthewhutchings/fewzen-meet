# Matthew cloud workers

Use [Matthew Live](../v3/README.md) for real-time calls. The legacy Qwen voice launcher is disabled. Ming Tuned speech runs on this Mac or on its own temporary live worker. Use the live app to enable that GPU for up to 30 minutes. A paid speech session transfers clip 013 and its transcript. The service sends individual reply texts to the worker. The browser renders the avatar on this Mac.

Use [Generation Studio](../generation/README.md) for prepared video. Its GPU receives prepared audio and avatar assets separately. An allocation for one workflow does not power the other.

For the live speech worker, a copy of the pinned Ming source checkout is required at `.fewzen-avatar/matthew/ming/source`, installed by `bash fewzen/lab/setup-matthew.sh`. Run the live server on the Studio Mac. Read `GET /v1/guide/live` for API usage. To inspect or release an idle live worker manually, use the following commands from the repository root.

```sh
FEWZEN_MING_LIVE=1 node fewzen/runpod/control.mjs status
FEWZEN_MING_LIVE=1 node fewzen/runpod/control.mjs terminate
```

## Video generation

For directed offline presenter footage on a dedicated GPU, see the [Wan speech-to-video workflow](wan/README.md). The following legacy trial details apply to the original video backend.

Send the launch secret as an Authorization Bearer token over HTTPS. Keep it out of URLs and logs.

- POST /jobs accepts `video: true`, `profile: "wide"` and up to 30 seconds of base64 mono 16 kHz signed PCM in `pcm16`. Text requests are disabled.
- GET /jobs lists jobs, progress, live and busy flags.
- GET /jobs/{id}/{name} downloads a listed file.

- DELETE /jobs/{id} cancels pending or active work or removes a completed job.

The trial allows 40 jobs including finished entries. Each running job times out after 30 minutes. Automatic pod shutdown can interrupt jobs sooner.

From the project root the helper uses the current pod ID and launcher credential in the ignored .fewzen-avatar/runpod/state.json. The credential grants access to live calls and connected tools too. Keep it on trusted machines and out of public site code. A replacement pod has a new endpoint and credential.

```sh
node fewzen/runpod/queue.mjs url
node fewzen/runpod/queue.mjs list
node fewzen/runpod/queue.mjs download JOB_ID
```

Submissions return a job ID. Download after the status reaches Ready. Files go into .fewzen-avatar/runpod/JOB_ID. HTTP 409 means a call is in progress. For a shared local and cloud queue, use [Generation Studio](../generation/README.md#choosing-a-worker) on port 8791. Its dedicated queue pod runs separately from this live launcher.

## Optional neural trial

After the normal deployment, run `node fewzen/runpod/control.mjs pro-trial` from the project root. This requires the existing Business source and lab flash-mac checkout at e7dc9cbe563684b97670f66d19dcf8d2aa2c9045. It uploads the portrait and inference code to the same pod, installs isolated dependencies and downloads about 11 GB of models. Check /tmp/studio-install.log on the pod. GET /jobs reports wide availability.

## Neural widescreen

The pod generates a 640×640 performance at 25 fps. The Mac composites it at 1080p30 and adds the original Ming audio. Check fast blinks, teeth and jacket edges before publishing.

Deploy the code and optional pro-trial assets together. The pro-trial pack requires the original business portrait, fewzen/avatar/rooms.png, .fewzen-avatar/models/modnet.onnx and local FFmpeg. The 768 trial needs more free VRAM than the shared live pod normally has. To test with a dedicated GPU after provisioning the assets, run the following from /tmp/pro, with a WAV already in the working directory.

```sh
PYTHONPATH=packages HF_HUB_OFFLINE=1 PYTORCH_CUDA_ALLOC_CONF=expandable_segments:True python studio.py example.wav 768 768
PYTHONPATH=packages python /tmp/app/runpod/wide.py example.mp4 close.mp4 --room rooms.png --model modnet.onnx --zoom 1.24
```
