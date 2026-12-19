#!/bin/bash
# Local metrics only. No external service receives any audio or images.
set -euo pipefail
umask 077
cd "$(dirname "$0")/../../.."
rerender=0
if [[ $# -eq 1 && $1 == --rerender ]]; then
    rerender=1
elif (( $# )); then
    echo "Usage: ./Fewzen.command --evaluate [--rerender]" >&2
    exit 2
fi
tool=fewzen/lab/evaluation
cache=.fewzen-avatar
lab=$cache/lab
repo=$cache/THEval
rev=cfe23fe1804c29bbc1b84fe6eeb2cd94c24098f5
env=$cache/theval-env
python=$env/bin/python
out=$lab/mouth-model/theval
mkdir -p "$out"
if [[ ! -s "$lab/mouth-model/restoration.pt" || ! -s "$lab/mouth-model/materials.npz" ]]; then
    echo "Train the mouth and detail filter first. See fewzen/lab/README.md."
    exit 1
fi
if [[ ! -d "$repo/.git" ]]; then
    git clone --no-checkout https://github.com/Newbyl/THEval.git "$repo"
    git -C "$repo" checkout --detach "$rev"
fi
if [[ $(git -C "$repo" rev-parse HEAD) != "$rev" ]] || ! git -C "$repo" diff --quiet HEAD; then
    echo "Expected the unmodified THEval source at $rev in $repo"
    exit 1
fi
[[ -x "$python" ]] || uv venv -p 3.11 "$env"
uv pip install -p "$python" -r "$tool/requirements.txt"
export MPLCONFIGDIR="$PWD/$env/mpl" OMP_NUM_THREADS=3 PYTORCH_ENABLE_MPS_FALLBACK=1
export TORCH_FORCE_WEIGHTS_ONLY_LOAD=1
weight=musiq_koniq_ckpt-e95806b9.pth
wdir=$HOME/.cache/torch/hub/pyiqa
export TORCH_HOME=$HOME/.cache/torch
mkdir -p "$wdir"
if [[ ! -s "$wdir/$weight" ]]; then
    curl -fLsS --retry 2 "https://huggingface.co/chaofengc/IQA-PyTorch-Weights/resolve/main/$weight" -o "$wdir/$weight.part"
    mv "$wdir/$weight.part" "$wdir/$weight"
fi
echo "e95806b9eae5f3814c410f574ba8e552362bd5bc63d758ed5b97860f5d6185aa  $wdir/$weight" | shasum -a 256 -c -
for line in calls figures tomorrow; do
    if [[ ! -s "$lab/samples/contact-$line.wav" || ! -s "$lab/samples/contact-$line.phones.json" ]]; then
        PYTHONPATH=fewzen/lab "$lab/venv/bin/python" fewzen/lab/flashhead/trials.py
        break
    fi
done
: > "$out/clips.txt"
for mode in adaptive restore trained driver stable; do
    flag="--$mode"
    if [[ $mode == driver ]]; then flag=--driver-only; fi
    for portrait in business relaxed studio; do
        missing=()
        for line in calls figures tomorrow; do
            file="$lab/$portrait-contact-$line-performance-$mode.mp4"
            if (( rerender )) || [[ ! -s "$file" ]]; then
                missing+=("$lab/samples/contact-$line.wav")
            fi
            echo "$file" >> "$out/clips.txt"
        done
        if (( ${#missing[@]} )); then ./Fewzen.command --render "$portrait" "${missing[@]}" "$flag"; fi
    done
done
# Rebuild the paired review from the exact exports used by the benchmark.
bash fewzen/lab/flashhead/adaptive.sh
# Decode the actual AAC streams. Keep audio only for this run.
audio=$(mktemp -d "$out/audio.XXXXXXXX")
trap 'rm -f "$audio"/*.wav; rmdir "$audio"' EXIT
while IFS= read -r item; do
    ffmpeg -nostdin -v error -y -i "$item" -ar 16000 -ac 1 "$audio/$(basename "$item" .mp4).wav"
done < "$out/clips.txt"
measure() {
    local name=$1 script=$2
    shift 2
    echo "Running THEval $name"
    PYTHONPATH="$PWD/$tool/mac" "$python" -u "$script" --video_txt "$out/clips.txt" \
        --output_txt "$out/$name.csv" "$@" 2>"$out/$name.log" || { tail -c 1200 "$out/$name.log"; exit 1; }
}
measure mouth_quality "$tool/mouth.py"
for name in lip_dynamics eyebrow_dynamics; do measure "$name" "$repo/Naturalness/$name.py"; done
for name in lip_sync silent_lip_stability; do measure "$name" "$repo/Synchronization/$name.py" --audio_folder "$audio"; done
PYTHONPATH=fewzen/lab "$cache/env/bin/python" "$tool/motion.py"
# Optional. Use the verified, locally installed SyncNet to check the lag and
# recover known artificial offsets on the exact Stable exports being scored.
if [[ -s "$cache/syncnet/syncnet_v2.model" ]]; then
    echo "Checking Stable timing with SyncNet"
    timing_files=()
    while IFS= read -r item; do
        if [[ "$item" == *-stable.mp4 ]]; then timing_files+=("$item"); fi
    done < "$out/clips.txt"
    bash fewzen/lab/check_sync.sh "${timing_files[@]}" >"$out/sync.tmp"
    mv "$out/sync.tmp" "$out/sync.log"
else
    rm -f "$out/sync.log"
fi
"$python" "$tool/report.py"
echo "Report ready. Open /evaluation in the local lab. Raw data in $out"
