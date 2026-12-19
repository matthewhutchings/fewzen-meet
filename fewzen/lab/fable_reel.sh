#!/bin/bash
set -euo pipefail
umask 077
cd "$(dirname "$0")/../../.fewzen-avatar/lab"
opts=(-r 25 -c:v libx264 -pix_fmt yuv420p -crf 13 -preset veryfast -c:a aac -b:a 160k -movflags +faststart)
ffmpeg -v error -y -i business-thursday-performance.mp4 -i studio-thanks-performance.mp4 -i relaxed-listen-performance.mp4 \
  -i samples/thursday.wav -i samples/thanks.wav -i samples/listen.wav \
  -filter_complex '[0:v][3:a][1:v][4:a][2:v][5:a]concat=n=3:v=1:a=1[v][a]' -map '[v]' -map '[a]' "${opts[@]}" fable-rehearsal.mp4
ffmpeg -v error -y -i business-thursday-original.mp4 -i business-thursday-performance.mp4 -i samples/thursday.wav \
  -filter_complex '[0:v]crop=248:226:388:144[l];[1:v]crop=248:226:388:144[r];[l][r]hstack=2,scale=992:452:flags=lanczos[v]' -map '[v]' -map 2:a "${opts[@]}" mouth-review.mp4
