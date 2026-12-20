#!/bin/bash
set -euo pipefail
umask 077
mkdir -p /tmp/deepseek
cd /tmp/deepseek
export HF_HUB_DISABLE_XET=1 HF_HUB_DOWNLOAD_TIMEOUT=180
# The video setup installs huggingface_hub concurrently.
for attempt in {1..120}; do
  python -c 'import huggingface_hub' 2>/dev/null && break
  sleep 3
done
python - <<'PY'
from huggingface_hub import hf_hub_download
from pathlib import Path
import hashlib
p=Path(hf_hub_download("unsloth/Qwen3-Coder-30B-A3B-Instruct-GGUF","Qwen3-Coder-30B-A3B-Instruct-Q4_K_M.gguf",revision="b17cb02dd882d5b6ab62fc777ad2995f19668350"))
with p.open('rb') as f:
    if hashlib.file_digest(f,"sha256").hexdigest()!="fadc3e5f8d42bf7e894a785b05082e47daee4df26680389817e2093056f088ad":
        raise RuntimeError("Invalid model")
Path("qwen.gguf").unlink(missing_ok=True)
Path("qwen.gguf").symlink_to(p)
print("Verified Qwen3-Coder weights")
PY
pip install --disable-pip-version-check --no-deps --target /tmp/deepseek/packages 'diskcache==5.6.3' 'https://github.com/abetlen/llama-cpp-python/releases/download/v0.3.19-cu124/llama_cpp_python-0.3.19-cp311-cp311-linux_x86_64.whl#sha256=195ad33af8cc5b1f0e6d128be4fd42858251a84dc9a80429b0175103b75780e6'
# The PyTorch runtime keeps its CUDA libraries inside the Python environment.
for lib in /opt/conda/lib/python*/site-packages/nvidia/{cuda_runtime,cublas}/lib/*.so.12; do
  ln -sf "$lib" packages/llama_cpp/lib/
done
PYTHONPATH=packages python -c 'import llama_cpp; assert llama_cpp.llama_supports_gpu_offload()'
touch qwen-ready

# Install independently so coding remains usable while the second model downloads.
python - <<'PY'
from huggingface_hub import hf_hub_download
from pathlib import Path
import hashlib
p = Path(hf_hub_download("unsloth/Qwen3-14B-GGUF", "Qwen3-14B-Q4_K_M.gguf",
                         revision="a04a82c4739b3ef5fa6da7d10261db2c67dd1985"))
with p.open("rb") as f:
    if hashlib.file_digest(f,"sha256").hexdigest() != "5eaa0870bd81ed3b58a630a271234cfa604e43ffb3a19cd68e54a80dd9d52a66":
        raise RuntimeError("Invalid reasoning model")
Path("reason.gguf").unlink(missing_ok=True)
Path("reason.gguf").symlink_to(p)
Path("reason-ready").touch()
print("Verified Qwen3 14B weights")
PY
