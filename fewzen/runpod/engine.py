"""Single GPU, single active session. Bind only to loopback."""

import time
from pathlib import Path

import numpy as np
import torch
from fastapi import FastAPI, Request
from fastapi.responses import StreamingResponse
from faster_qwen3_tts import FasterQwen3TTS
from faster_whisper import WhisperModel
from transformers import AutoModelForCausalLM, AutoTokenizer

app = FastAPI()
ref = Path("ref.txt").read_text().strip()
tts = FasterQwen3TTS.from_pretrained(
    "Qwen/Qwen3-TTS-12Hz-0.6B-Base",
    device="cuda",
    dtype=torch.bfloat16,
    attn_implementation="sdpa",
)
if not Path("/tmp/batch").exists():
    asr = WhisperModel("small.en", device="cuda", compute_type="float16")
    brain = "Qwen/Qwen3-4B-Instruct-2507"
    tokenizer = AutoTokenizer.from_pretrained(brain)
    llm = AutoModelForCausalLM.from_pretrained(
        brain, dtype=torch.bfloat16, device_map="cuda:0"
    ).eval()


@app.post("/listen")
async def listen(request: Request):
    pcm = np.frombuffer(await request.body(), dtype="<i2").astype(np.float32) / 32768
    segments, _ = asr.transcribe(
        pcm,
        language="en",
        beam_size=3,
        hotwords="Fewzen, Matthew, Remarkably",
        condition_on_previous_text=False,
        vad_filter=True,
        vad_parameters={"min_silence_duration_ms": 350},
    )
    return {
        "text": " ".join(
            x.text.strip() for x in segments if x.no_speech_prob < 0.7
        ).strip()
    }


@app.post("/think")
def think(params: dict):
    chat = tokenizer.apply_chat_template(
        params["messages"],
        tools=params.get("tools") or None,
        tokenize=False,
        add_generation_prompt=True,
    )
    enc = tokenizer(chat, return_tensors="pt").to("cuda")
    if enc.input_ids.shape[1] > 20000:
        return {"text": "Could you narrow that down a little?"}
    with torch.inference_mode():
        out = llm.generate(
            **enc,
            max_new_tokens=240 if params.get("tools") else 72,
            do_sample=False,
            pad_token_id=tokenizer.eos_token_id,
        )
    return {
        "text": tokenizer.decode(
            out[0, enc.input_ids.shape[1] :], skip_special_tokens=True
        ).strip()
    }


def voice(text):
    started = False
    for samples, sr, _ in tts.generate_voice_clone_streaming(
        text=text,
        language="English",
        ref_audio="ref.wav",
        ref_text=ref,
        chunk_size=4,
        max_new_tokens=min(480, 64 + len(text) * 2),
    ):
        assert sr == 24000
        x = np.asarray(samples, dtype=np.float32).reshape(-1)
        if not started:
            hits = np.flatnonzero(abs(x) > 0.014)
            if not hits.size:
                continue
            x = x[max(0, hits[0] - 1200) :]
            started = True
        if len(x):
            yield (np.clip(x, -1, 1) * 32767).astype("<i2").tobytes()


@app.post("/speak")
def speak(params: dict):
    return StreamingResponse(
        voice(params["text"][:300]), media_type="application/octet-stream"
    )


if __name__ == "__main__":
    import uvicorn

    a = time.monotonic()
    wav = b"".join(voice("Hello, how can I help?"))
    print("Warmed up", len(wav), time.monotonic() - a)
    if not Path("/tmp/batch").exists():
        print(
            think({"messages": [{"role": "user", "content": "Say hello in one word."}]})
        )
    uvicorn.run(app, host="127.0.0.1", port=8290, access_log=False)
