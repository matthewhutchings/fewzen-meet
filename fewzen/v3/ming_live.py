"""One Ming Tuned speaker. Never write conversation audio or text to disk."""
import base64
import json
import os
import random
import sys
import time
from pathlib import Path

import numpy as np


def message(samples, started, total):
    return dict(pcm=base64.b64encode(samples.astype("<f4").tobytes()).decode(),
                elapsed=round(time.monotonic() - started, 4), seconds=total / 24000)


class LiveVoice:
    def __init__(self, model, path, transcript):
        import torch
        self.tts = model
        self.path = str(path)
        self.transcript = transcript
        self.torch = torch
        # Keep the approved reference in memory for this worker only.
        model.cache_prompts = True
        self.seed()
        with torch.inference_mode():
            self.prompt, self.speaker = model.prepare_prompt(self.path, True)
            self.rng = (torch.cuda.get_rng_state() if model.device.startswith("cuda")
                        else torch.mps.get_rng_state())
            self.cpu_rng = torch.get_rng_state()

    def seed(self):
        random.seed(217)
        np.random.seed(217)
        self.torch.manual_seed(217)

    def samples(self, text, streaming):
        import tts_tasks
        torch = self.torch
        model = self.tts.model
        self.seed()
        torch.set_rng_state(self.cpu_rng)
        if self.tts.device.startswith("cuda"):
            torch.cuda.set_rng_state(self.rng)
        else:
            torch.mps.set_rng_state(self.rng)
        options = dict(task="BASIC", controls={"speed": "中速"}, language_id="English",
                       text=text, prompt_text=self.transcript, use_spk_emb=True,
                       prompt_wav_path=self.path)
        if not streaming:
            yield self.tts.synthesize(**options, raw_text=True).cpu().float().numpy().reshape(-1)
            return

        request = tts_tasks.build_task_generation_kwargs(**options)
        tokens = model.sample(prompt=request["prompt"], text=request["text"],
                              spk_emb=[e.clone() for e in self.speaker],
                              instruction=request["instruction"], prompt_latent=self.prompt,
                              prompt_text=self.transcript, cfg=request["cfg"], sigma=request["sigma"],
                              temperature=request["temperature"])
        cache, state, pending = None, (None, None, None), []
        for latent, final in tokens:
            pending.append(latent)
            if len(pending) < 4 and not final:
                continue
            wave, state, cache = model.audio.decode(
                torch.cat(pending, dim=1), past_key_values=cache, use_cache=True,
                stream_state=state, last_chunk=final)
            pending.clear()
            if wave.numel():
                yield wave.cpu().float().numpy().reshape(-1)
            if final:
                return
        raise ValueError("Reply exceeds Ming context")

    def speak(self, text, streaming=False):
        if not isinstance(text, str) or not 0 < len(text.strip()) <= 210:
            raise ValueError("Use a short line")
        started, total = time.monotonic(), 0
        with self.torch.inference_mode(), self.torch.autocast(
            "cuda", dtype=self.torch.bfloat16,
            enabled=streaming and self.tts.device.startswith("cuda"),
        ):
            for wave in self.samples(text.strip(), streaming):
                if self.tts.sample_rate != 24000:
                    from scipy.signal import resample_poly
                    wave = resample_poly(wave, 24000, self.tts.sample_rate)
                if not np.isfinite(wave).all():
                    raise ValueError("Invalid audio")
                if not total:
                    active = np.flatnonzero(abs(wave) > 0.009)
                    if not len(active):
                        continue
                    wave = wave[max(0, int(active[0]) - 1080):]
                if not streaming:
                    active = np.flatnonzero(abs(wave) > 0.009)
                    wave = wave[:int(active[-1]) + 3000]
                total += len(wave)
                yield message(wave, started, total)
        if total < 2400:
            raise ValueError("Silent reply")
        yield dict(end=True, seconds=total / 24000, generator="ming-tuned")


def local():
    sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "lab"))
    from matthew import Matthew, load_ming
    voice = Matthew()
    return LiveVoice(load_ming(), voice.path, voice.transcript)


if __name__ == "__main__":
    wire, sys.stdout = sys.stdout, sys.stderr
    os.environ["TQDM_DISABLE"] = "1"
    speaker = local()
    print(json.dumps(dict(ready=True, rate=24000, generator="ming-tuned")), file=wire, flush=True)
    for line in sys.stdin:
        try:
            for event in speaker.speak(json.loads(line)["text"]):
                print(json.dumps(event), file=wire, flush=True)
        except Exception as exc:
            print(type(exc).__name__, file=sys.stderr)
            print('{"error":"Ming Tuned could not generate that reply"}', file=wire, flush=True)
