#!/usr/bin/env bash
# Run inside a fresh, dedicated PyTorch 2.7.1 CUDA 12.6 pod. No exposed ports.
set -euo pipefail
umask 077
cd /tmp
if [[ -e comfy ]]; then
  echo "A ComfyUI directory already exists. Use that installation or a fresh pod." >&2
  exit 1
fi
apt-get update -qq
DEBIAN_FRONTEND=noninteractive apt-get install -y -qq ffmpeg
python - <<'PY'
import urllib.request
urllib.request.urlretrieve("https://codeload.github.com/Comfy-Org/ComfyUI/tar.gz/refs/tags/v0.6.0", "comfy.tgz")
PY
echo '432588933f78be0b3b2c270792561658efe84ba66ac020ebd1f5e38afef8fab0  comfy.tgz' | sha256sum -c -
mkdir comfy
tar xzf comfy.tgz --strip-components=1 -C comfy
cd comfy
grep -vE '^comfyui-(workflow|embedded)' requirements.txt >worker-requirements.txt
python -m pip install --disable-pip-version-check --no-cache-dir -r worker-requirements.txt \
  transformers==4.57.3 huggingface_hub==0.36.2 av==18.1.1 numpy==2.2.6
export HF_HUB_DISABLE_XET=1 HF_HUB_DOWNLOAD_TIMEOUT=180
python - <<'PY'
import hashlib
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from huggingface_hub import hf_hub_download

models = {
    "diffusion_models/wan2.2_s2v_14B_fp8_scaled.safetensors": "140e75af5534ac3d91e710d9df756f7032addd64b341ba2c1c70e3e6da9aa216",
    "audio_encoders/wav2vec2_large_english_fp16.safetensors": "f0017a43ea57ef6b3d4866be607844bbd8cada6d30966f7d70044ed0d63d3f9e",
    "vae/wan_2.1_vae.safetensors": "2fc39d31359a4b0a64f55876d8ff7fa8d780956ae2cb13463b0223e15148976b",
    "loras/wan2.2_t2v_lightx2v_4steps_lora_v1.1_high_noise.safetensors": "698321cb86bd30c4af06c9b84e656a1048c8cb54e06d50694536fb5de37fde41",
    "text_encoders/umt5_xxl_fp8_e4m3fn_scaled.safetensors": "c3355d30191f1f066b26d93fba017ae9809dce6c627dda5f6a66eaa651204f68",
}
def fetch(name):
    repo, rev = ("Wan_2.1_ComfyUI_repackaged", "d6258323e18f14c60d37899da97ca555f3118259") if name.startswith("text_encoders/") else ("Wan_2.2_ComfyUI_Repackaged", "5df3a4a3ed0628002308022198249dbbbd045d09")
    src = Path(hf_hub_download("Comfy-Org/" + repo, "split_files/" + name, revision=rev))
    with src.open("rb") as handle:
        if hashlib.file_digest(handle, "sha256").hexdigest() != models[name]:
            raise ValueError("Invalid weight file " + name)
    dest = Path("models") / name
    dest.parent.mkdir(parents=True, exist_ok=True)
    dest.symlink_to(src)
    print("Verified", name, flush=True)
with ThreadPoolExecutor(3) as pool:
    list(pool.map(fetch, models))
PY
export HF_HUB_OFFLINE=1
exec python -u main.py --listen 127.0.0.1 --disable-all-custom-nodes --disable-api-nodes --preview-method none --reserve-vram 1.4
