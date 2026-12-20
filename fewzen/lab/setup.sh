#!/bin/bash
# Local voice and motion assets. No photo, speech or chat is sent for processing.
set -euo pipefail
umask 077
cd "$(dirname "$0")/../.."
lab=.fewzen-avatar/lab
mkdir -p "$lab/kokoro" "$lab/qwen/speech_tokenizer"
if [[ ! -s .fewzen-avatar/wide/business-idle.mp4 ]]; then bash fewzen/avatar/setup.sh --wide; fi
[[ -x "$lab/venv/bin/python" ]] || uv venv --no-project -p 3.12 "$lab/venv"
uv pip install -p "$lab/venv/bin/python" mlx-audio==0.6.12 kokoro-onnx==0.6.1 onnx==1.24.0 onnxruntime==1.32.0 soundfile==0.14.0 pillow==13.0.0
fetch_model(){
  if [[ ! -s "$2" ]]; then
    curl -fsSL --retry 3 "$1" -o "$2.part"
    mv "$2.part" "$2"
  fi
}
for file in onnx/model_quantized.onnx voices/{bm_george,bm_daniel,bm_fable,bm_lewis,af_bella}.bin; do
  fetch_model "https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/resolve/main/$file" "$lab/kokoro/${file##*/}"
done
for file in config.json generation_config.json merges.txt model.safetensors model.safetensors.index.json preprocessor_config.json speech_tokenizer/{config.json,configuration.json,model.safetensors,preprocessor_config.json} tokenizer_config.json vocab.json; do
  fetch_model "https://huggingface.co/mlx-community/Qwen3-TTS-12Hz-0.6B-CustomVoice-4bit/resolve/08c72cad5e2fd0f41730c8bd1f28149585e46361/$file" "$lab/qwen/$file"
done
fetch_model 'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task' "$lab/face.task"
shasum -a 256 -c fewzen/lab/sha256.txt
if [[ ${1:-} == --rebuild || ! -s "$lab/relaxed.jpg" || ! -s "$lab/business.jpg" || ! -s "$lab/studio.jpg" ]]; then
  rm -f "$lab/performance-ready"
  .fewzen-avatar/env/bin/python fewzen/avatar/render.py speech
  .fewzen-avatar/env/bin/python fewzen/lab/atlas.py
fi
if [[ ${1:-} == --bench || ${1:-} == --rebuild || ! -s "$lab/results.json" ]]; then
  [[ -x "$lab/measure/bin/python" ]] || uv venv --no-project -p 3.11 "$lab/measure"
  uv pip install -p "$lab/measure/bin/python" mediapipe==1.4.0 faster-whisper==1.2.1
  "$lab/venv/bin/python" fewzen/lab/benchmark.py
  "$lab/measure/bin/python" fewzen/lab/assess.py
fi
