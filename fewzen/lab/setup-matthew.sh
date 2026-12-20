#!/bin/bash
# Install only the public model. This script never opens the speaker's files.
set -euo pipefail
umask 077
cd "$(dirname "$0")/../.."
model=.fewzen-avatar/matthew/ming
pins=fewzen/lab/ming.pins
source_commit=c88c023ea6ccc08fd1e7a1d289cb6246c21deff1
mkdir -p "$model/mac"
if [[ ! -d "$model/source/.git" ]]; then
  git clone https://github.com/inclusionAI/Ming-3.0-tts.git "$model/source"
fi
git -C "$model/source" checkout --detach "$source_commit"
git -C "$model/source" diff --quiet "$source_commit" || { echo 'Check the Ming source checkout' >&2; exit 1; }
[[ -x "$model/env/bin/python" ]] || uv venv --no-project --python 3.11 "$model/env"
uv pip install --python "$model/env/bin/python" -r "$model/source/requirements.txt" \
  huggingface_hub==0.36.2 numpy==2.2.6 onnxruntime==1.22.1 einops==0.8.1 'scipy<1.16' sentencepiece
# MPS cannot add mixed BF16 and FP32 tensors here. Use FP32 for all Ming operations.
for name in modeling_bailingmm.py ming_tts.py; do
  sed -e 's/torch.bfloat16/torch.float32/g' \
      -e "s/device_type='cuda', dtype=torch.float32/device_type='cpu', enabled=False/g" \
      "$model/source/$name" > "$model/mac/$name"
done
revision=$(sed -n 's/^REVISION = "\(.*\)"/\1/p' fewzen/lab/matthew.py)
base=https://huggingface.co/inclusionAI/Ming-3.0-tts-0.5b/resolve/$revision
while read -r digest name; do
  file=$model/$name
  if [[ -s "$file" ]] && echo "$digest  $file" | shasum -a 256 -c - >/dev/null; then
    continue
  fi
  echo "Installing $name"
  curl -fsSL --retry 3 --connect-timeout 15 "$base/$name" -o "$file.part"
  echo "$digest  $file.part" | shasum -a 256 -c -
  mv "$file.part" "$file"
done < "$pins"
echo 'Ming 3.0 Tuned film voice verified.'

# Direct phone timing for English films. Speech generation stays offline.
phones=.fewzen-avatar/matthew/phones.onnx
digest=6e4db638b07c60c9fb9523b32e33f9b251f21449bbce98cc5cfef8148cfea32a
if ! (echo "$digest  $phones" | shasum -a 256 -c - >/dev/null 2>&1); then
  curl -fsSL --retry 3 --connect-timeout 15 'https://huggingface.co/proclivitystudios/vitouphy-wav2vec2-xls-r-300m-timit-phoneme-ONNX/resolve/88e0ecc4e4a005f34851c7c519371c9d78bf63c7/onnx/model_quantized.onnx' -o "$phones.part"
  echo "$digest  $phones.part" | shasum -a 256 -c -
  mv "$phones.part" "$phones"
fi

# Install the matching HeadAudio weights separately from the vendored source.
head_audio=fewzen/three/headaudio/model-en-mixed.bin
digest=0358f68989b5861f9b7d18871b010fa6cbf88a53bda4954a954d8c548bbcf251
if ! (echo "$digest  $head_audio" | shasum -a 256 -c - >/dev/null 2>&1); then
  curl -fsSL --retry 3 --connect-timeout 15 'https://raw.githubusercontent.com/met4citizen/HeadAudio/9f7654914559cf3beaf731117d2efa91958ef640/dist/model-en-mixed.bin' -o "$head_audio.part"
  echo "$digest  $head_audio.part" | shasum -a 256 -c -
  mv "$head_audio.part" "$head_audio"
fi
