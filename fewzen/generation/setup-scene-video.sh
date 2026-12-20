#!/bin/bash
# Install the standalone Metal renderer on an Apple Silicon Mac.
set -euo pipefail
umask 077
cd "$(dirname "$0")/../.."
home=.fewzen-avatar/scene-video
mkdir -p "$home"
cd "$home"
if [ ! -x venv/bin/python ]; then uv venv --python 3.12 venv; fi
uv pip install --python venv/bin/python mlx-gen==0.41.1 mlx==0.32.4
venv/bin/python -c 'from mflux.models.wan.model.wan_vae import Wan2_2_VAE'
download() {
  local file=$1 digest=$2 url=$3
  if [[ ! -f "$file" ]]; then
    curl --fail --location --silent --show-error --retry 4 --continue-at - "$url" -o "$file.part"
    echo "$digest  $file.part" | shasum -a 256 -c -
    mv "$file.part" "$file"
  else
    echo "$digest  $file" | shasum -a 256 -c -
  fi
}
download sd.zip 588c11ae7dcce1edfda5c19fc61a254a44e58a224b96a7b9cc2a025658a179ca \
  https://github.com/leejet/stable-diffusion.cpp/releases/download/master-1276-24a221f/sd-master-24a221f-bin-Darwin-macOS-26.7.3-arm64.zip
unzip -qo sd.zip sd-cli libstable-diffusion.dylib '*.txt'
chmod +x sd-cli
./sd-cli --help >/dev/null
download fastwan.gguf b62f50ff87c4dfa2910c6883d45015e05b709366581698b302e259e7f25c9208 \
  https://huggingface.co/Green-Sky/FastWan2.2-TI2V-5B-FullAttn-GGUF/resolve/3e8fe5537b1200654868aa24ea8d0f4012fb3a1e/FastWan2.2-TI2V-5B-q8_0.gguf &
dit=$!
download t5.gguf eaea358bb438c5d211721a4feecc162000e3636e9cb96f51e216f1f44ebd12ce \
  https://huggingface.co/city96/umt5-xxl-encoder-gguf/resolve/b535255bee98c2b0a59ea7c0ae2dcd0c6657b3b7/umt5-xxl-encoder-Q5_K_M.gguf &
text=$!
download vae.safetensors e40321bd36b9709991dae2530eb4ac303dd168276980d3e9bc4b6e2b75fed156 \
  https://huggingface.co/Comfy-Org/Wan-2.2/resolve/5df3a4a3ed0628002308022198249dbbbd045d09/split_files/vae/wan2.2_vae.safetensors &
vae=$!
wait "$dit"
wait "$text"
wait "$vae"
touch .ready
