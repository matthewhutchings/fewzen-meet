#!/bin/bash
set -euo pipefail
umask 077
cd "$(dirname "$0")/../.."
repo=.fewzen-avatar/syncnet
py=.fewzen-avatar/env/bin/python
rev=907c0b579c2e2d83f0eae1b2ac9e720cde4e5623
if [[ ! -d $repo/.git ]]; then
  git clone --no-checkout https://github.com/joonson/syncnet_python "$repo"
  git -C "$repo" checkout -q --detach "$rev"
fi
[[ $(git -C "$repo" rev-parse HEAD) == "$rev" ]] || { echo "Unexpected SyncNet version"; exit 1; }
uv pip install -p "$py" scipy==1.16.3 python-speech-features==0.6 >&2
file=$repo/syncnet_v2.model
if [[ ! -s "$file" ]]; then
  curl -fsSL --retry 3 https://www.robots.ox.ac.uk/~vgg/software/lipsync/data/syncnet_v2.model -o "$file.part"
  mv "$file.part" "$file"
fi
echo "961e8696f888fce4f3f3a6c3d5b3267cf5b343100b238e79b2659bff2c605442  $file" | shasum -a 256 -c - >&2
exec "$py" -u fewzen/lab/sync_check.py --controls "$@"
