"""Warm sequential comparisons. First playable accounts for streaming underruns."""

import base64, io, json, os, subprocess, time, statistics
from pathlib import Path
import numpy as np
import soundfile as sf
from voices import Kokoro, lab, rate

clock = time.perf_counter
texts = [
    "Could we move the meeting to Friday?",
    "Perfect. Please send me the revised proposal by five.",
    "I think we should check the numbers before we decide.",
]
warmup = "Thanks for the update."
report = {"texts": texts, "results": []}
out = lab / "samples"
out.mkdir(exist_ok=True)


def bench(key, title, synth):
    t = clock()
    list(synth(warmup))
    warm = clock() - t
    trials = []
    for i, text in enumerate(texts):
        samples = []
        events = []
        t = clock()
        elapsed = 0
        for audio, phones in synth(text):
            events.append((clock() - t, elapsed))
            elapsed += len(audio) / rate
            samples.append(audio)
        full = clock() - t
        audio = np.concatenate(samples)
        onset = np.flatnonzero(abs(audio) > 0.009)[0] / rate
        delay = max(arrival - offset for arrival, offset in events)
        sf.write(out / f"{key}-{i}.wav", audio, rate)
        trials.append(
            dict(
                seconds=round(elapsed, 3),
                first=round(events[0][0] * 1000),
                ready=round((delay + onset) * 1000),
                ms=round(full * 1000),
                rtf=round(full / elapsed, 3),
                phones=phones,
            )
        )
    stats = {
        k: statistics.median(v[k] for v in trials)
        for k in ["first", "ready", "ms", "rtf"]
    }
    print(title, stats, flush=True)
    report["results"].append(
        dict(key=key, title=title, trials=trials, warmup=round(warm, 2), **stats)
    )
    (lab / "results.json").write_text(json.dumps(report))


def mac(text):
    subprocess.run(
        [
            "say",
            "-v",
            "Daniel",
            "-o",
            str(out / "daniel-mac.wav"),
            "--file-format=WAVE",
            "--data-format=LEI16@24000",
            text,
        ],
        check=True,
    )
    yield sf.read(out / "daniel-mac.wav", dtype="float32")[0], []


def docker(text):
    worker.stdin.write(json.dumps({"type": "say", "text": text}) + "\n")
    worker.stdin.flush()
    for line in worker.stdout:
        e = json.loads(line)
        if e["event"] == "audio":
            yield np.frombuffer(base64.b64decode(e["audio"]), "<f4"), []
        if e["event"] == "audioEnd":
            worker.stdin.write('{"type":"played"}\n')
            worker.stdin.flush()
            return
    raise RuntimeError("speech worker stopped")


def qwen(text):
    for r in model.generate(
        text=text,
        voice=current_speaker,
        lang_code="english",
        stream=True,
        streaming_interval=0.4,
        max_tokens=145,
        temperature=temp,
    ):
        assert r.sample_rate == rate
        yield np.array(r.audio).reshape(-1), []


if __name__ == "__main__":
    bench("mac", "macOS · Daniel", mac)
    worker = subprocess.Popen(
        [
            "docker",
            "run",
            "--rm",
            "--network",
            "none",
            "-i",
            "--mount",
            f"type=bind,src={Path.cwd()}/fewzen/room,dst=/room,readonly",
            "--entrypoint",
            "/app/.venv/bin/python",
            "ghcr.io/joinly-ai/joinly:v0.5.4",
            "-u",
            "/room/chrome_audio.py",
        ],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        text=True,
    )
    try:
        for line in worker.stdout:
            if '"loaded"' in line:
                break
        worker.stdin.write('{"type":"ready"}\n')
        bench("meet", "Meet · Bella", docker)
    finally:
        worker.stdin.close()
        worker.wait(timeout=25)
    engine = Kokoro()
    for name in ("george", "daniel", "fable", "lewis"):
        bench(name, "Kokoro · " + name.title(), lambda text: [engine.speak(text, name)])
    os.environ["HF_HUB_OFFLINE"] = "1"
    import mlx.core as mx
    from mlx_audio.tts.utils import load_model

    mx.random.seed(42)
    model = load_model(str(lab / "qwen"))
    current_speaker, temp = "ryan", 0.65
    bench("ryan", "Qwen3 · Ryan", qwen)
    current_speaker, temp = "aiden", 0.9
    mx.random.seed(123)
    bench("aiden", "Qwen3 · Aiden", qwen)
