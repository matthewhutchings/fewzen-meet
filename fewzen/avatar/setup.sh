#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/../.."
umask 077
cache=.fewzen-avatar
mkdir -p "$cache"/{models,whisper}
if [[ ! -d "$cache/LivePortrait" ]]; then
  git clone https://github.com/KlingAIResearch/LivePortrait.git "$cache/LivePortrait"
  git -C "$cache/LivePortrait" checkout --detach 9b294b3d0536135442ea73cb01e6cb3ca7029dd3
fi
[[ $(git -C "$cache/LivePortrait" rev-parse HEAD) == 9b294b3d0536135442ea73cb01e6cb3ca7029dd3 ]]
[[ -x "$cache/env/bin/python" ]] || uv venv --no-project -p 3.11 "$cache/env"
uv pip install -p "$cache/env/bin/python" torch==2.9.1 numpy==2.4.6 pyyaml==6.0.5 opencv-python-headless==5.1.0.95 faster-whisper==1.2.1 onnxruntime==1.32.0
download(){
  if [[ ! -s "$2" ]]; then
    curl -fsSL --retry 3 "https://huggingface.co/$1" -o "$2.part"
    mv "$2.part" "$2"
  fi
}
for part in appearance_feature_extractor motion_extractor spade_generator warping_module; do
  download "KwaiVGI/LivePortrait/resolve/main/liveportrait/base_models/$part.pth" "$cache/models/$part.pth"
done
download KwaiVGI/LivePortrait/resolve/main/liveportrait/retargeting_models/stitching_retargeting_module.pth "$cache/models/eye.pth"
download Xenova/modnet/resolve/main/onnx/model.onnx "$cache/models/modnet.onnx"
for part in config.json model.bin tokenizer.json vocabulary.txt; do
  download "Systran/faster-whisper-base.en/resolve/main/$part" "$cache/whisper/$part"
done
shasum -a 256 -c fewzen/avatar/sha256.txt
if [[ ${1:-} != --wide ]] || ! (for file in "$cache"/{business,studio,relaxed}-{idle,nod}.mp4; do [[ -s "$file" ]] || exit 1; done); then
  "$cache/env/bin/python" fewzen/avatar/render.py
fi
"$cache/env/bin/python" fewzen/avatar/widescreen.py
bash fewzen/avatar/compare.sh
