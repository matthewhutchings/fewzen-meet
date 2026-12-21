"""Dedicated single-speaker HTTPS proxy backend. No call recording or tools."""
import functools
import hmac
import json
import sys
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from ming_live import LiveVoice

sys.path.insert(0, str(Path("source").resolve()))
from loguru import logger
from ming_tts import MingTTS

logger.disable("modeling_bailingmm")
secret = Path("secret").read_text()
if len(secret) != 64:
    raise RuntimeError("Missing session credential")
speaker = LiveVoice(MingTTS("model", text_normalization=False),
                    "reference.wav", Path("reference.txt").read_text())
lock = threading.Lock()


class Handler(BaseHTTPRequestHandler):
    timeout = 15

    def log_message(self, *args):
        pass

    def authorized(self):
        if hmac.compare_digest(self.headers.get("Authorization", "").encode(), ("Bearer " + secret).encode()):
            return True
        self.send_error(401)
        return False

    def do_GET(self):
        if self.authorized():
            self.send_response(200 if self.path == "/ready" else 404)
            self.end_headers()

    def do_POST(self):
        if not self.authorized():
            return
        try:
            size = int(self.headers["Content-Length"] or "0")
            if self.path != "/speak" or not 0 < size <= 2048:
                raise ValueError()
            text = json.loads(self.rfile.read(size))["text"]
            if not isinstance(text, str) or not 0 < len(text.strip()) <= 210:
                raise ValueError()
        except (KeyError, TypeError, ValueError):
            return self.send_error(400)
        if not lock.acquire(timeout=2):
            return self.send_error(409)
        try:
            self.send_response(200)
            self.send_header("Content-Type", "application/x-ndjson")
            self.send_header("Cache-Control", "no-store, no-transform")
            self.send_header("X-Accel-Buffering", "no")
            self.end_headers()
            for event in speaker.speak(text, streaming=True):
                self.wfile.write(json.dumps(event).encode() + b"\n")
        except (BrokenPipeError, ConnectionResetError):
            pass
        except Exception as error:
            print("Ming error", type(error).__name__)
            self.wfile.write(b'{"error":"Ming Tuned reply failed"}\n')
        finally:
            lock.release()


def accelerate_flow():
    # Replay the same ten denoising steps for each fixed-shape speech patch.
    # Noise stays outside the graph so the tuned seed and sampling order hold.
    import torch
    import fm.CFM as flow

    flow.get_epss_timesteps = functools.lru_cache(maxsize=4)(flow.get_epss_timesteps)
    sampler = speaker.tts.model.flowloss.cfm
    sample = sampler.sample
    graph = None
    inputs = {}
    options = {}
    result = None

    def replay(**kwargs):
        nonlocal graph, result
        if graph is None:
            for name, value in kwargs.items():
                if torch.is_tensor(value):
                    inputs[name] = value.clone()
                else:
                    options[name] = value
            stream = torch.cuda.Stream()
            stream.wait_stream(torch.cuda.current_stream())
            with torch.cuda.stream(stream):
                for _ in range(3):
                    sample(**inputs, **options)
            torch.cuda.current_stream().wait_stream(stream)
            graph = torch.cuda.CUDAGraph()
            with torch.cuda.graph(graph, stream=stream):
                result = sample(**inputs, **options)
        for name, target in inputs.items():
            target.copy_(kwargs[name])
        graph.replay()
        return result.clone()

    sampler.sample = replay


accelerate_flow()
list(speaker.speak("What did you have in mind?", streaming=True))
server = ThreadingHTTPServer(("0.0.0.0", 8080), Handler)
Path("ready").touch()
server.serve_forever()
