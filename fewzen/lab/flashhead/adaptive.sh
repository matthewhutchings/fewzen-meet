#!/bin/bash
# Build paired close-ups and a clean, wide rehearsal from matching Fable takes.
set -euo pipefail
umask 077
cd "$(dirname "$0")/../../../.fewzen-avatar/lab"
options=(-r 25 -c:v libx264 -pix_fmt yuv420p -crf 12 -preset veryfast -c:a aac -b:a 160k -movflags +faststart)

pair_mouths() {
    local engine=$1 output=$2 left=trained right=adaptive
    if [[ $output == adaptive-blind ]]; then left=adaptive; right=trained; fi
    if [[ $output == restore-review ]]; then left=adaptive; right=restore; fi
    if [[ $output == stable-review ]]; then left=restore; right=stable; fi
    shift 2
    local inputs=() n=0 join="" filters="" clip
    for clip in "$@"; do
        inputs+=(-i "$clip-$engine-$left.mp4" -i "$clip-$engine-$right.mp4" -i "samples/${clip#*-}.wav")
        filters+="[$n:v]crop=208:234:408:148[l$n];[$((n+1)):v]crop=208:234:408:148[r$n];"
        filters+="[l$n][r$n]hstack=2[p$n];"
        join+="[p$n][$((n+2)):a]"
        n=$((n+3))
    done
    filters+="$join concat=n=$#:v=1:a=1[joined][voice];[joined]scale=1152:648:flags=lanczos[video]"
    ffmpeg -nostdin -v error -y "${inputs[@]}" -filter_complex "$filters" \
        -map '[video]' -map '[voice]' "${options[@]}" "$output.tmp.mp4"
    mv "$output.tmp.mp4" "$output.mp4"
}

clips=(business-contact-calls studio-contact-figures relaxed-contact-tomorrow)
pair_mouths performance adaptive-review "${clips[@]}"
# Encode both orders from the same inputs so neither face is mirrored or re-encoded.
pair_mouths performance adaptive-blind "${clips[@]}"

wide_rehearsal() {
local treatment=$1 inputs=()
for clip in "${clips[@]}"; do
    inputs+=(-i "$clip-performance-$treatment.mp4" -i "samples/${clip#*-}.wav")
done
ffmpeg -nostdin -v error -y "${inputs[@]}" \
    -filter_complex '[0:v][1:a][2:v][3:a][4:v][5:a]concat=n=3:v=1:a=1[v][a]' \
    -map '[v]' -map '[a]' "${options[@]}" "$treatment-rehearsal.tmp.mp4"
mv "$treatment-rehearsal.tmp.mp4" "$treatment-rehearsal.mp4"
}
wide_rehearsal adaptive
if [[ -s business-contact-calls-performance-restore.mp4 && -s studio-contact-figures-performance-restore.mp4 && -s relaxed-contact-tomorrow-performance-restore.mp4 ]]; then
    pair_mouths performance restore-review "${clips[@]}"
    wide_rehearsal restore
    if [[ -s business-contact-calls-performance-stable.mp4 && -s studio-contact-figures-performance-stable.mp4 && -s relaxed-contact-tomorrow-performance-stable.mp4 ]]; then
        pair_mouths performance stable-review "${clips[@]}"
        wide_rehearsal stable
    fi
fi
if [[ -s business-thursday-flashhead-adaptive.mp4 && -s business-fable-0-flashhead-adaptive.mp4 &&
      -s business-thursday-flashhead-trained.mp4 && -s business-fable-0-flashhead-trained.mp4 ]]; then
    pair_mouths flashhead adaptive-pro business-thursday business-fable-0
fi
