"""One private llama.cpp subprocess per queue pod. Only the two public routes accept a chat key."""

import asyncio
import ctypes
import hmac
import json
import os
from pathlib import Path
import signal
import sys

from fastapi import HTTPException, Request
from fastapi.responses import JSONResponse, StreamingResponse

ROOT = Path("/tmp/deepseek")
MODEL = "deepseek-r1"


def infer():
    # CUDA allocations must not outlive the front-end process.
    ctypes.CDLL(None).prctl(1, signal.SIGKILL, 0, 0, 0)
    if os.getppid() == 1:
        return
    from llama_cpp import Llama

    def emit(data):
        print(json.dumps(data, ensure_ascii=False), flush=True)

    model = Llama(
        model_path=str(ROOT / "model.gguf"),
        n_ctx=8192,
        n_batch=512,
        n_gpu_layers=-1 if sys.argv[1] == "gpu" else 0,
        n_threads=4,
        verbose=False,
    )
    emit({"ready": True})
    for line in sys.stdin:
        try:
            result = model.create_chat_completion(model=MODEL, **json.loads(line))
            if isinstance(result, dict):
                emit(result)
            else:
                for item in result:
                    emit(item)
        except ValueError:
            emit(
                {
                    "error": {
                        "message": "Check prompt length and generation parameters.",
                        "type": "invalid_request_error",
                    }
                }
            )
        except Exception:
            emit({"error": {"message": "Inference failed", "type": "server_error"}})
        emit(None)


class Chat:
    def __init__(self, busy):
        self.busy = busy
        self.lock = asyncio.Lock()
        self.proc = None
        self.device = None

    async def stop(self):
        p, self.proc = self.proc, None
        if p and p.returncode is None:
            try:
                p.kill()
            except ProcessLookupError:
                pass
            await p.wait()

    async def video_priority(self):
        if self.device == "gpu":
            # Let a short answer finish, but never hold the video queue indefinitely.
            try:
                await asyncio.wait_for(self.lock.acquire(), 15)
            except asyncio.TimeoutError:
                if self.device == "gpu":
                    await self.stop()
                return
            try:
                if self.device == "gpu":
                    await self.stop()
            finally:
                self.lock.release()

    async def load(self):
        device = "cpu" if self.busy() else "gpu"
        if self.device == device and self.proc and self.proc.returncode is None:
            return self.proc
        await self.stop()
        self.device = device
        env = dict(os.environ, PYTHONPATH=str(ROOT / "packages"))
        if device == "cpu":
            env["CUDA_VISIBLE_DEVICES"] = ""
        self.proc = p = await asyncio.create_subprocess_exec(
            sys.executable,
            str(Path(__file__).resolve()),
            device,
            env=env,
            stdin=-1,
            stdout=-1,
            stderr=asyncio.subprocess.DEVNULL,
            limit=1048576,
        )
        if not json.loads(await asyncio.wait_for(p.stdout.readline(), 75)).get("ready"):
            raise RuntimeError("DeepSeek startup failed")
        return p

    async def generate(self, data):
        async with self.lock:
            complete = False
            try:
                async with asyncio.timeout(300):
                    p = await self.load()
                    p.stdin.write(json.dumps(data).encode() + b"\n")
                    await p.stdin.drain()
                    while True:
                        item = json.loads(await p.stdout.readline())
                        if item is None:
                            complete = True
                            break
                        yield item
            except (OSError, ValueError, TimeoutError, RuntimeError):
                yield {
                    "error": {
                        "message": "Inference interrupted. Retry shortly.",
                        "type": "server_error",
                    }
                }
            finally:
                if not complete:
                    await self.stop()


def install(public, busy):
    chat = Chat(busy)
    key = (ROOT / "key").read_bytes().strip()
    if len(key) < 32:
        raise RuntimeError("Missing chat key")

    def auth(req):
        if not hmac.compare_digest(
            req.headers.get("authorization", "").encode(), b"Bearer " + key
        ):
            raise HTTPException(
                401, "Invalid API key", headers={"WWW-Authenticate": "Bearer"}
            )
        if not (ROOT / "ready").exists():
            raise HTTPException(503, "DeepSeek is starting")

    @public.get("/v1/models")
    async def models(request: Request):
        auth(request)
        return {
            "object": "list",
            "data": [
                {"id": MODEL, "object": "model", "created": 0, "owned_by": "fewzen"}
            ],
        }

    @public.post("/v1/chat/completions")
    async def chat_completion(request: Request):
        auth(request)
        raw = bytearray()
        async for chunk in request.stream():
            if len(raw) + len(chunk) > 262144:
                raise HTTPException(413)
            raw.extend(chunk)
        try:
            req = json.loads(raw)
        except ValueError:
            raise HTTPException(400, "Invalid JSON")
        if not isinstance(req, dict) or req.get("model") != MODEL:
            raise HTTPException(400, "Use model deepseek-r1")
        messages = req.get("messages")
        if (
            not isinstance(messages, list)
            or not messages
            or not all(
                isinstance(m, dict)
                and m.get("role") in ("user", "assistant", "system")
                and isinstance(m.get("content"), str)
                for m in messages
            )
        ):
            raise HTTPException(400, "Expected text chat messages")
        limit = req.get("max_completion_tokens", req.get("max_tokens", 2048))
        if (
            type(limit) is not int
            or not 1 <= limit <= 8192
            or type(req.get("stream", False)) is not bool
        ):
            raise HTTPException(400, "Invalid max_tokens or stream")
        if req.get("tools") or req.get("n", 1) != 1:
            raise HTTPException(400, "Only single text completions are supported")
        data = {
            k: req[k]
            for k in (
                "messages",
                "temperature",
                "top_p",
                "stream",
                "stop",
                "frequency_penalty",
                "presence_penalty",
                "seed",
            )
            if req.get(k) is not None
        }
        data["max_tokens"] = limit
        if chat.lock.locked():
            raise HTTPException(
                429, "Chat busy. Retry shortly.", headers={"Retry-After": "2"}
            )
        if data.get("stream"):

            async def events():
                async for item in chat.generate(data):
                    yield "data: " + json.dumps(item) + "\n\n"
                yield "data: [DONE]\n\n"

            return StreamingResponse(
                events(),
                media_type="text/event-stream",
                headers={"Cache-Control": "no-store", "X-Accel-Buffering": "no"},
            )
        result = [item async for item in chat.generate(data)]
        item = result[-1]
        if "error" in item:
            return JSONResponse(
                item,
                status_code=400
                if item["error"]["type"] == "invalid_request_error"
                else 503,
            )
        return item

    return chat


if __name__ == "__main__":
    infer()
