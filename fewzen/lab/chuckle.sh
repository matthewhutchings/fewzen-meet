#!/bin/bash
# Compare two renderings of the same recorded chuckle on all three portraits.
set -euo pipefail
umask 077
cd "$(dirname "$0")/../.."
lab=.fewzen-avatar/lab
demo=$lab/samples/chuckle.wav
if [[ ! -s "$demo" ]]; then
    # Jody Bruchon, CC0. https://freesound.org/people/jodybruchon/sounds/459455/
    mkdir -p "$lab/samples"
    tmp=$(mktemp -d "$lab/chuckle.XXXXXXXX")
    trap 'rm -f "$tmp/chuckle.mp3" "$tmp/sample.wav"; rmdir "$tmp"' EXIT
    curl -fsSL --retry 2 https://cdn.freesound.org/previews/459/459455_7872308-hq.mp3 -o "$tmp/chuckle.mp3"
    echo "0098d0af5367129438b8b06bbac90858f8a0b12ae4a0ffc206d4564646b93cb1  $tmp/chuckle.mp3" | shasum -a 256 -c -
    ffmpeg -nostdin -v error -i "$tmp/chuckle.mp3" -af 'afade=t=in:st=0:d=0.012,afade=t=out:st=1.37:d=0.08,adelay=480:all=1,apad=whole_dur=2.72' -ar 24000 -ac 1 -t 2.72 "$tmp/sample.wav"
    mv "$tmp/sample.wav" "$demo"
fi

inputs=()
filter="" pairs="" wides=""
index=0
for name in relaxed business studio; do
    for mode in stable laugh; do
        file="$lab/$name-chuckle-performance-$mode.mp4"
        if [[ ! -s "$file" || "$demo" -nt "$file" || ${1:-} == --rerender ]]; then
            ./Fewzen.command --render "$name" "$demo" "--$mode"
        fi
        inputs+=(-i "$file")
    done
    inputs+=(-i "$demo")
    filter+="[$index:v]crop=272:306:376:94[a$index];"
    filter+="[$((index+1)):v]split=2[b$index][wide$index];"
    filter+="[b$index]crop=272:306:376:94[c$index];"
    filter+="[a$index][c$index]hstack=2[p$index];"
    filter+="[$((index+2)):a]asplit=2[l$index][r$index];"
    pairs+="[p$index][l$index]"
    wides+="[wide$index][r$index]"
    index=$((index+3))
done
filter+="$pairs concat=n=3:v=1:a=1[pair][a];[pair]scale=1152:648:flags=lanczos[review];"
filter+="$wides concat=n=3:v=1:a=1[rehearsal][b]"
opts=(-r 25 -c:v libx264 -pix_fmt yuv420p -crf 12 -preset veryfast -c:a aac -b:a 160k -movflags +faststart)
ffmpeg -nostdin -v error -y "${inputs[@]}" -filter_complex "$filter" \
    -map '[review]' -map '[a]' "${opts[@]}" "$lab/chuckle-review.tmp.mp4" \
    -map '[rehearsal]' -map '[b]' "${opts[@]}" "$lab/chuckle-rehearsal.tmp.mp4"
for kind in review rehearsal; do
    mv "$lab/chuckle-$kind.tmp.mp4" "$lab/chuckle-$kind.mp4"
    echo "$lab/chuckle-$kind.mp4"
done
