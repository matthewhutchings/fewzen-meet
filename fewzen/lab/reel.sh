#!/bin/bash
set -euo pipefail
umask 077
cd "$(dirname "$0")/../../.fewzen-avatar/lab"
ffmpeg -loglevel error -y -i business-plan-performance.mp4 -i studio-studio-performance.mp4 -i relaxed-home-performance.mp4 \
  -i samples/plan.wav -i samples/studio.wav -i samples/home.wav \
  -filter_complex '[0:v][3:a][1:v][4:a][2:v][5:a]concat=n=3:v=1:a=1[v][a]' -map '[v]' -map '[a]' \
  -r 25 -c:v libx264 -preset veryfast -crf 14 -pix_fmt yuv420p -c:a aac -b:a 128k -movflags +faststart rehearsal.mp4
ffmpeg -loglevel error -y -i business-morning-neural-expressive.mp4 -i business-morning-performance.mp4 \
  -filter_complex '[0:v]crop=500:480:262:0[l];[1:v]crop=500:480:262:0[r];[l][r]hstack=inputs=2[v]' \
  -map '[v]' -map 1:a -c:v libx264 -preset veryfast -crf 14 -pix_fmt yuv420p -c:a copy -movflags +faststart before-after.mp4
