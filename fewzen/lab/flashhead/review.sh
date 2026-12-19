#!/bin/bash
# Make separate matched-pair reviews for real-time and offline rendering.
set -euo pipefail
umask 077
cd "$(dirname "$0")/../../../.fewzen-avatar/lab"
options=(-r 25 -c:v libx264 -pix_fmt yuv420p -crf 12 -preset veryfast -c:a aac -b:a 160k -movflags +faststart)
compare_mouth(){
    local engine=$1 output=$2
    ffmpeg -nostdin -loglevel error -y \
        -i "business-thursday-$engine.mp4" -i "business-thursday-$engine-trained.mp4" -i samples/thursday.wav \
        -i "business-fable-0-$engine.mp4" -i "business-fable-0-$engine-trained.mp4" -i samples/fable-0.wav \
        -filter_complex '
            [0:v]crop=192:216:416:168[a]; [1:v]crop=192:216:416:168[b];
            [3:v]crop=192:216:416:168[c]; [4:v]crop=192:216:416:168[d];
            [a][b]hstack=2[thursday]; [c][d]hstack=2[friday];
            [thursday][2:a][friday][5:a]concat=n=2:v=1:a=1[pair][sound];
            [pair]scale=1152:648:flags=lanczos[video]' \
        -map '[video]' -map '[sound]' "${options[@]}" "$output.tmp.mp4"
    mv "$output.tmp.mp4" "$output.mp4"
}
compare_mouth performance trained-review
if [[ -s business-thursday-flashhead-trained.mp4 && -s business-fable-0-flashhead-trained.mp4 ]]; then
    compare_mouth flashhead trained-pro
fi
if [[ -s studio-thanks-performance-trained.mp4 && -s relaxed-listen-performance-trained.mp4 ]]; then
    ffmpeg -nostdin -loglevel error -y \
        -i business-thursday-performance-trained.mp4 -i studio-thanks-performance-trained.mp4 \
        -i relaxed-listen-performance-trained.mp4 -i samples/thursday.wav -i samples/thanks.wav -i samples/listen.wav \
        -filter_complex '[0:v][3:a][1:v][4:a][2:v][5:a]concat=n=3:v=1:a=1[v][a]' \
        -map '[v]' -map '[a]' "${options[@]}" trained-rehearsal.tmp.mp4
    mv trained-rehearsal.tmp.mp4 trained-rehearsal.mp4
fi
