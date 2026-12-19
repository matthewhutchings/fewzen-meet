#!/bin/bash
set -euo pipefail
umask 077
cd "$(dirname "$0")/../.."
dir=.fewzen-avatar/ditto
rev=c3e47eee2e626500017a0556b470d6d4182f85e8
if [[ ! -d $dir/.git ]]; then
  git clone --no-checkout https://github.com/antgroup/ditto-talkinghead.git "$dir"
  git -C "$dir" checkout --detach "$rev"
fi
[[ $(git -C "$dir" rev-parse HEAD) == "$rev" ]] || { echo 'Unexpected Ditto version'; exit 1; }
mkdir -p "$dir/weights"
fetch_weight(){
  local dest="$dir/weights/$1.onnx"
  if [[ ! -f $dest ]]; then
    curl -fLSs --retry 2 "https://huggingface.co/digital-avatar/ditto-talkinghead/resolve/e4a2f60328ee7c32af585ac4b3cce299e4c8e254/ditto_onnx/$1.onnx" -o "$dest.part"
    echo "$2  $dest.part" | shasum -a 256 -c -
    mv "$dest.part" "$dest"
  fi
  echo "$2  $dest" | shasum -a 256 -c -
}
fetch_weight hubert 327a5b90c0bfb9df251c9af91d0bea5e6284dbb0a4d02814f1d3ace6b4c2b5aa
fetch_weight lmdm_v0.4_hubert ea6664518746a1c2e13db496ffe97216da715742be83e069a02cc86873c6dcfc
exec .fewzen-avatar/env/bin/python -u fewzen/lab/neural.py "$@"
