#!/bin/bash
# Assemble a silent widescreen review with a nod after each listening loop.
set -euo pipefail
umask 077
cd "$(dirname "$0")/../../.fewzen-avatar/wide"
inputs=()
for mode in business studio relaxed; do
  inputs+=(-i "$mode-idle.mp4" -i "$mode-nod.mp4")
done
ffmpeg -loglevel error -y "${inputs[@]}" -filter_complex \
  '[0:v][1:v]concat=n=2:v=1:a=0[a];[2:v][3:v]concat=n=2:v=1:a=0[b];[4:v][5:v]concat=n=2:v=1:a=0[c];[a][b][c]concat=n=3:v=1:a=0[out]' \
  -map '[out]' -an -c:v libx264 -pix_fmt yuv420p -crf 16 -movflags +faststart portraits.mp4
