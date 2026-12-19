#!/usr/bin/env bash
# Optional after the live app is running. Run inside the existing trial container.
set -euo pipefail
umask 077
cd /tmp/pro
rm -f ready
if [[ -f /tmp/batch ]]; then until grep -q ^DONE /tmp/setup.log; do sleep 3; done; fi
python -m pip install --no-deps --target packages diffusers==0.36.0 loguru==0.7.3 opencv-python-headless==4.12.0.88 pyloudnorm ftfy easydict imageio importlib_metadata zipp wcwidth
python - <<'PY'
from huggingface_hub import hf_hub_download, snapshot_download
import hashlib
for line in open("weights.pins"):
    digest, filename, url=line.split()
    repo,tail=url.split("huggingface.co/")[1].split("/resolve/")
    rev,path=tail.split("/",1)
    hf_hub_download(repo,path,revision=rev,local_dir=filename[:-len(path)])
    with open(filename,"rb") as f:
        if hashlib.file_digest(f,"sha256").hexdigest()!=digest:
            raise ValueError(filename)
snapshot_download("Qwen/Qwen3-TTS-12Hz-1.7B-Base",local_dir="voice",allow_patterns=["*.safetensors","*.json","*.txt"])
PY
PYTHONPATH=packages HF_HUB_OFFLINE=1 python -c 'import studio, qwen_tts'
touch ready
