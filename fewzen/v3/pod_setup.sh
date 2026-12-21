#!/bin/bash
set -euo pipefail
umask 077
cd /tmp/voice
export PIP_DISABLE_PIP_VERSION_CHECK=1 HF_HUB_DISABLE_XET=1 HF_HUB_DOWNLOAD_TIMEOUT=180 PIP_NO_CACHE_DIR=1
pip install huggingface_hub==0.36.2 soundfile==0.12.1 numpy==2.2.6 onnxruntime==1.22.1 einops==0.8.1 accelerate==1.3.0 diffusers==0.33.0 sentencepiece inflect loguru 'scipy<1.16' transformers==4.46.3 x_transformers==2.9.2
python - <<'PY'
from concurrent.futures import ThreadPoolExecutor
import hashlib
from pathlib import Path
from huggingface_hub import hf_hub_download
Path("model").mkdir(exist_ok=True)
def download(line):
    digest, name = line.split()
    p = hf_hub_download("inclusionAI/Ming-3.0-tts-0.5b", name, revision="ffd36ab5764c39c7e5565dfed66a3aeeced58ab9")
    with open(p, "rb") as f:
        if hashlib.file_digest(f, "sha256").hexdigest() != digest:
            raise RuntimeError("Unexpected Ming model file")
    link = Path("model") / name
    link.unlink(missing_ok=True)
    link.symlink_to(p)
with ThreadPoolExecutor(4) as pool:
    list(pool.map(download, Path("ming.pins").read_text().splitlines()))
PY
export HF_HUB_OFFLINE=1 TRANSFORMERS_OFFLINE=1 OMP_NUM_THREADS=4 TQDM_DISABLE=1
exec python -u pod_server.py
