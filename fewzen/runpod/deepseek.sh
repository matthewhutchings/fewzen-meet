#!/bin/bash
set -euo pipefail
umask 077
mkdir -p /tmp/deepseek
cd /tmp/deepseek
export HF_HUB_DISABLE_XET=1 HF_HUB_DOWNLOAD_TIMEOUT=180
python - <<'PY'
from huggingface_hub import hf_hub_download
from pathlib import Path
import hashlib
p=Path(hf_hub_download("bartowski/DeepSeek-R1-Distill-Qwen-7B-GGUF","DeepSeek-R1-Distill-Qwen-7B-Q4_K_M.gguf",revision="361004151d4f4f6b446dc5e6d46fbf4422a80d5f"))
with p.open('rb') as f:
    if hashlib.file_digest(f,"sha256").hexdigest()!="731ece8d06dc7eda6f6572997feb9ee1258db0784827e642909d9b565641937b":
        raise RuntimeError("Invalid model")
Path("model.gguf").unlink(missing_ok=True)
Path("model.gguf").symlink_to(p)
print("Verified DeepSeek weights")
PY
pip install --disable-pip-version-check --no-deps --target /tmp/deepseek/packages 'diskcache==5.6.3' 'https://github.com/abetlen/llama-cpp-python/releases/download/v0.3.19-cu124/llama_cpp_python-0.3.19-cp311-cp311-linux_x86_64.whl#sha256=195ad33af8cc5b1f0e6d128be4fd42858251a84dc9a80429b0175103b75780e6'
# The PyTorch runtime keeps its CUDA libraries inside the Python environment.
for lib in /opt/conda/lib/python*/site-packages/nvidia/{cuda_runtime,cublas}/lib/*.so.12; do
  ln -sf "$lib" packages/llama_cpp/lib/
done
PYTHONPATH=packages python -c 'import llama_cpp; assert llama_cpp.llama_supports_gpu_offload()'
touch ready
