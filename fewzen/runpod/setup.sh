#!/bin/bash
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq libatomic1 sox libsndfile1 libegl1 libgles2 libgl1 libvulkan1 ffmpeg
pip install --disable-pip-version-check qwen-tts==0.1.1 faster-whisper==1.2.1 faster-qwen3-tts==0.3.2 playwright==1.66.1 uvicorn==0.58.0 websockets==17.4 nodejs-wheel==24.19.0 transformers==4.57.3
playwright install --with-deps chromium >/tmp/chrome.log 2>&1 &
browser=$!
python - <<'PY'
from huggingface_hub import snapshot_download
from pathlib import Path
for name in ['Qwen/Qwen3-TTS-12Hz-0.6B-Base','Qwen/Qwen3-4B-Instruct-2507','Systran/faster-whisper-small.en']:
    if Path('/tmp/batch').exists() and 'TTS' not in name:continue
    snapshot_download(name,ignore_patterns=['*.onnx','*.gguf','*.pt','*.h5','*.msgpack'])
PY
wait "$browser"
echo DONE
