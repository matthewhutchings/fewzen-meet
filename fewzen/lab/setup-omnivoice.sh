#!/bin/bash
# Install only the public model. This script never opens the speaker's files.
set -euo pipefail
umask 077
cd "$(dirname "$0")/../.."
model=.fewzen-avatar/matthew/omnivoice
pins=fewzen/lab/omnivoice.pins
if [[ ! -x .fewzen-avatar/lab/venv/bin/python ]]; then
  echo 'Run bash fewzen/lab/setup.sh to install the local audio environment first.' >&2
  exit 1
fi
revision=$( .fewzen-avatar/lab/venv/bin/python -c 'import sys; sys.path.insert(0, "fewzen/lab"); from matthew import OMNI_REVISION; print(OMNI_REVISION)' )
base=https://huggingface.co/mlx-community/OmniVoice-bfloat16/resolve/$revision
mkdir -p "$model/audio_tokenizer"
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
echo 'OmniVoice film voice model verified.'
