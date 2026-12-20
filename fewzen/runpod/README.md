# Matthew cloud trial

Open the private launcher in Chrome. The launcher contains an access secret. Keep it private, especially when Fewzen tools are connected. The same file works in Chrome on another computer while the pod is up. It loads the cloud app over HTTPS and removes the access fragment from the address bar. Only one call runs at a time.

```sh
open -a "Google Chrome" .fewzen-avatar/runpod/launch.html
node fewzen/runpod/control.mjs status
```

The browser captures the microphone, detects pauses and interruptions and decodes VP8 and PCM. The pod runs Whisper small.en, Qwen3 4B Instruct, Qwen3 TTS Base with Matthew clip 013, and the existing 3D rig in Chromium using NVIDIA Vulkan WebGL. There is no OpenAI request or fallback. The control API uses the Runpod key on the deployment machine only. The optional Fewzen key is passed over HTTPS and held in server memory. The MCP bridge applies the selected approval policy for the call. Keep **Review changes** selected while assessing tool accuracy. Anyone with the launcher can select hands-free mode.

**End** releases the call. Runpod charges while the GPU remains allocated, including when no calls are active. The automatic stop is measured from allocation. The pod uses temporary container storage. To release it immediately, the following command permanently terminates the trial pod and discards its environment.

```sh
node fewzen/runpod/control.mjs terminate
```

Recording is optional. Save the WebM and transcript from the page after ending a call. The cloud trial does not automatically archive to the Mac history server. Avoid long recordings because the browser buffers them in memory.

## Fresh deployment

Run from the meetings repository with Node 25, Python 3, tar, the installed three.js dependencies and the original private assets. A fresh launch incurs GPU charges. Remove the stopped trial pod before provisioning a replacement. The argument specifies hours from 0.5 to 2. The script checks the secure cloud rate and requires automatic stop. If a request fails during allocation, check the Runpod console before retrying.

```sh
node fewzen/runpod/launch.mjs 2 --fewzen
```

Set RUNPOD_API_KEY in the ignored root .env. Include --fewzen only to enable FEWZEN_MCP_KEY on this pod. Without that option untick Fewzen MCP before starting. Deployment uses an allowlist of render assets, an approved voice reference and the application files. It does not copy workspace history or .env. First installation downloads models and Chromium and can take several minutes. This is a temporary development deployment, with no background restart after automatic stop.

## Video generation

For directed offline presenter footage on a dedicated GPU, see the [Wan speech-to-video workflow](wan/README.md). The instructions below cover video in the live launcher.

Use [Generation Studio](../generation/README.md) on the Mac for new jobs. The pod lists completed files and accepts prepared narration for animation only. Live calls are separate.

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
