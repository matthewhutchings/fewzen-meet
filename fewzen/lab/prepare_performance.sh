#!/bin/bash
set -euo pipefail
umask 077
cd "$(dirname "$0")/../.."
cache=.fewzen-avatar
py=$cache/env/bin/python
repo=$cache/ampixa
rev=7200e67e3522fb4875bd64d3024d58872ad36445
weights=$cache/speech-model
manifest="$PWD/fewzen/lab/performance.sha256"
for portrait in business studio relaxed; do
  if [[ ! -e "$cache/lab/$portrait/4-0.png" || ! -e "$cache/lab/$portrait/5-0.png" ]]; then
    bash fewzen/lab/setup.sh --rebuild
    break
  fi
done
if [[ ! -d "$repo/.git" ]]; then
  git clone -q --no-checkout https://github.com/Ampixa/talkinghead.git "$repo"
  git -C "$repo" checkout -q --detach "$rev"
fi
[[ $(git -C "$repo" rev-parse HEAD) == "$rev" ]] || { echo "Unexpected Ampixa revision"; exit 1; }
uv pip install -p "$py" scipy==1.16.3 coremltools==9.0 ai-edge-litert==2.5.0
while read -r digest file; do
  dest="$weights/$file"
  if [[ ! -s "$dest" ]]; then
    mkdir -p "$(dirname "$dest")"
    curl -fsSL --retry 3 "https://huggingface.co/ampixa/talkinghead/resolve/4b65dd2b5df7c69264302a086d09dd999f26a185/$file" -o "$dest.part"
    echo "$digest  $dest.part" | shasum -a 256 -c -
    mv "$dest.part" "$dest"
  fi
done < "$manifest"
(cd "$weights"; shasum -a 256 -c "$manifest")
PYTHONPATH=fewzen/lab "$py" -c "from performance import prepare_portraits; prepare_portraits()"
"$py" fewzen/lab/oral.py
touch "$cache/lab/performance-ready"
