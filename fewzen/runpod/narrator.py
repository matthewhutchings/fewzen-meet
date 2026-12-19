import sys
from pathlib import Path

import numpy as np
import soundfile as sf
import torch
from qwen_tts import Qwen3TTSModel

model = Qwen3TTSModel.from_pretrained(
    "voice", device_map="cuda:0", dtype=torch.bfloat16, attn_implementation="sdpa"
)
prompt = model.create_voice_clone_prompt(
    ref_audio="/tmp/app/ref.wav", ref_text=Path("/tmp/app/ref.txt").read_text().strip()
)
text = sys.stdin.read().strip()
torch.manual_seed(145)
wav, sr = model.generate_voice_clone(
    text=text,
    language="English",
    voice_clone_prompt=prompt,
    non_streaming_mode=True,
    max_new_tokens=420,
    temperature=0.77,
    top_p=0.92,
)
if not np.isfinite(wav[0]).all() or len(wav[0]) > 32 * sr:
    raise ValueError("Invalid voice duration")
sf.write(sys.argv[1], np.pad(wav[0], (int(0.24 * sr), int(0.45 * sr))), sr)
