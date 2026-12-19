#!/bin/bash
# Install only the public model. This script never opens the speaker's files.
set -euo pipefail
umask 077
cd "$(dirname "$0")/../.."
model=.fewzen-avatar/matthew/qwen-base
pins=fewzen/lab/matthew.pins
if [[ ! -x .fewzen-avatar/lab/venv/bin/python ]]; then
  echo 'Run bash fewzen/lab/setup.sh to install the local audio environment first.' >&2
  exit 1
fi
revision=$( .fewzen-avatar/lab/venv/bin/python -c 'import sys; sys.path.insert(0, "fewzen/lab"); from matthew import REVISION; print(REVISION)' )
base=https://huggingface.co/mlx-community/Qwen3-TTS-12Hz-1.7B-Base-8bit/resolve/$revision
mkdir -p "$model/speech_tokenizer"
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
echo 'Matthew film voice model verified.'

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
