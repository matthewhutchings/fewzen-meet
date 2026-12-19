#!/bin/bash
# Optional offline SoulX-FlashHead Pro renderer for the lab portraits.
set -euo pipefail
umask 077
cd "$(dirname "$0")/../../.."
dir=fewzen/lab/flashhead
repo=.fewzen-avatar/flash-mac
venv=.fewzen-avatar/flash-env
py="$venv/bin/python"
rev=e7dc9cbe563684b97670f66d19dcf8d2aa2c9045
if [[ $(uname -s) != Darwin || $(uname -m) != arm64 ]]; then
    echo 'This renderer requires an Apple Silicon Mac.' >&2
    exit 1
fi
if [[ ! -d "$repo/.git" ]]; then
    git clone --quiet --no-checkout https://github.com/manmastersg/soulX-flashhead-local.git "$repo"
    git -C "$repo" checkout -q --detach "$rev"
fi
[[ $(git -C "$repo" rev-parse HEAD) == "$rev" ]] || { echo 'Unexpected FlashHead revision' >&2; exit 1; }
[[ -x "$py" ]] || uv venv --no-project -p 3.11 "$venv"
if ! cmp -s "$dir/requirements.txt" "$venv/requirements.txt"; then
    uv pip install -p "$py" -r "$dir/requirements.txt"
    cp "$dir/requirements.txt" "$venv/requirements.txt"
fi

# Only download pinned model files. Never send media to a web service.
while read -r hash file url; do
    if [[ ! -s "$file" ]]; then
        mkdir -p "$(dirname "$file")"
        echo "Downloading $file"
        curl --fail --location --retry 3 --progress-bar "$url" -o "$file.part"
        echo "$hash  $file.part" | shasum -a 256 -c -
        mv "$file.part" "$file"
    fi
done < "$dir/weights.pins"
export HF_HUB_OFFLINE=1 HF_HUB_DISABLE_TELEMETRY=1 TORCH_FORCE_WEIGHTS_ONLY_LOAD=1 PYTORCH_ENABLE_MPS_FALLBACK=1
exec "$py" -u "$dir/render.py" "$@"
