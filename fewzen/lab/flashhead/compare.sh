#!/bin/bash
# Show the live renderer and Pro against the exact same two Fable recordings.
set -euo pipefail
umask 077
cd "$(dirname "$0")/../../../.fewzen-avatar/lab"
output=$(mktemp -d ./flash-review.XXXXXXXX)
trap 'rm -f "$output/compare.mp4"; rmdir "$output"' EXIT
ffmpeg -nostdin -v error -y \
    -i business-fable-0-performance.mp4 -i business-fable-0-flashhead.mp4 -i samples/fable-0.wav \
    -i business-thursday-performance.mp4 -i business-thursday-flashhead.mp4 -i samples/thursday.wav \
    -filter_complex '
        [0:v]crop=320:360:352:30[a]; [1:v]crop=320:360:352:30[b];
        [3:v]crop=320:360:352:30[c]; [4:v]crop=320:360:352:30[d];
        [a][b]hstack=2[friday]; [c][d]hstack=2[thursday];
        [friday][2:a][thursday][5:a]concat=n=2:v=1:a=1[pair][sound];
        [pair]scale=1280:720:flags=lanczos[video]' \
    -map '[video]' -map '[sound]' -r 25 -c:v libx264 -pix_fmt yuv420p -crf 13 \
    -preset veryfast -c:a aac -b:a 160k -movflags +faststart "$output/compare.mp4"
mv "$output/compare.mp4" flashhead-comparison.mp4
echo "$PWD/flashhead-comparison.mp4"

if [[ -s studio-fable-0-flashhead.mp4 && -s relaxed-fable-0-flashhead.mp4 ]]; then
    ffmpeg -nostdin -v error -y \
        -i business-fable-0-flashhead.mp4 -i studio-fable-0-flashhead.mp4 \
        -i relaxed-fable-0-flashhead.mp4 -i samples/fable-0.wav \
        -filter_complex '
            [0:v]crop=384:384:320:28[a]; [1:v]crop=384:384:320:28[b];
            [2:v]crop=384:384:320:28[c]; [a][b][c]hstack=3[video]' \
        -map '[video]' -map 3:a -r 25 -c:v libx264 -pix_fmt yuv420p -crf 13 \
        -preset veryfast -c:a aac -b:a 160k -movflags +faststart "$output/compare.mp4"
    mv "$output/compare.mp4" flashhead-portraits.mp4
    echo "$PWD/flashhead-portraits.mp4"
fi
