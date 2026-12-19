#!/bin/bash
# Optional local quality predictor or the separate MuseTalk comparison.
set -euo pipefail
umask 077
cd "$(dirname "$0")/../.."
lab=.fewzen-avatar/lab
case "${1:-mos}" in
  mos) model=mos ;;
  muse)
    model=muse
    repo=.fewzen-avatar/muse-mlx
    rev=c6eb30ebd1ed4d043983209813370153de9346bf
    if [[ ! -d "$repo/.git" ]]; then
      git clone --quiet --no-checkout https://github.com/xocialize/musetalk-mlx.git "$repo"
      git -C "$repo" checkout -q --detach "$rev"
    fi
    [[ $(git -C "$repo" rev-parse HEAD) == "$rev" ]] || { echo "Unexpected MuseTalk MLX version"; exit 1; }
    uv pip install -p "$lab/venv/bin/python" opencv-python-headless==5.1.0.95 ;;
  *) echo "Expected mos or muse"; exit 1 ;;
esac
mkdir -p "$lab/$model"
while read -r hash path url; do
  [[ $path == "$lab/$model/"* ]] || continue
  if [[ ! -s $path ]]; then
    curl -fsSL --retry 3 "$url" -o "$path.part"
    echo "$hash  $path.part" | shasum -a 256 -c -
    mv "$path.part" "$path"
  fi
  echo "$hash  $path" | shasum -a 256 -c -
done < fewzen/lab/quality.pins
if [[ $model == mos ]]; then exec "$lab/venv/bin/python" fewzen/lab/speech_quality.py; fi
