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
MODEL = "qwen3-coder"
REASON = "qwen3-14b"
WINDOW = 32768


def fit_prompt(messages, count, limit):
    """Preserve instructions and the current request. Shorten old results first."""
    rows = [dict(m) for m in messages]
    sizes = [count(m["content"]) + 12 for m in rows]
    excess = sum(sizes) - limit
    if excess <= 0:
        return rows

    def result(row):
        return row["role"] == "user" and row["content"].startswith("<tool_response>")

    current = max(
        (i for i, m in enumerate(rows) if m["role"] == "user" and not result(m)),
        default=0,
    )
    for i, m in enumerate(rows):
        if excess <= 0:
            break
        if result(m) and sizes[i] > 800:
            original = m["content"]
            m["content"] = original[:320] + "\n[output shortened]\n" + original[-400:]
            size = count(m["content"]) + 12
            excess -= sizes[i] - size
            sizes[i] = size
    # Drop entire earlier exchanges, never just half of a tool call.
    starts = [i for i, m in enumerate(rows) if m["role"] == "user" and not result(m)]
    for start, end in zip(starts, starts[1:]):
        if excess <= 0:
            break
        for i in range(start, end):
            if rows[i]["role"] != "system":
                excess -= sizes[i]
                rows[i] = None
    for i in range(current + 1, len(rows) - 3):
        if excess <= 0:
            break
        if (
            rows[i]
            and rows[i]["role"] == "assistant"
            and rows[i + 1]
            and result(rows[i + 1])
        ):
            excess -= sizes[i] + sizes[i + 1]
            rows[i] = rows[i + 1] = None
    if excess > 0:
        raise ValueError("Instructions and current request exceed context")
    kept = [m for m in rows if m]
    note = (
        "Earlier context was shortened. Check current files and results before acting."
    )
    if kept[0]["role"] == "system":
        kept[0]["content"] += "\n" + note
    else:
        kept.insert(0, {"role": "system", "content": note})
    return kept


def reasoning_completion(model, request):
    # Start in Qwen's native thinking mode. Never send intermediate text to clients.
    messages = request.pop("messages")
    stream = request.pop("stream", False)
    prompt = "".join(
        f"<|im_start|>{m['role']}\n{m['content']}<|im_end|>\n" for m in messages
    )
    prompt += "<|im_start|>assistant\n<think>\n"
    request.setdefault("temperature", 0.6)
    request.setdefault("top_p", 0.95)
    result = model.create_completion(
        prompt=model.tokenize(prompt.encode(), special=True), **request
    )
    choice = result["choices"][0]
    _, closed, answer = choice["text"].rpartition("</think>")
    if (
        not closed
        or not answer.strip()
        or "<think>" in answer
        or choice["finish_reason"] == "length"
    ):
        return {
            "error": {
                "message": "Thinking budget exhausted. Increase effort or shorten the request.",
                "type": "invalid_request_error",
            }
        }
    result["model"] = REASON
    result["object"] = "chat.completion.chunk" if stream else "chat.completion"
    result["choices"] = [
        {
            "index": 0,
            "delta" if stream else "message": {
                "role": "assistant",
                "content": answer.strip(),
            },
            "finish_reason": choice["finish_reason"],
        }
    ]
    return result


def infer():
    # CUDA allocations must not outlive the front-end process.
    ctypes.CDLL(None).prctl(1, signal.SIGKILL, 0, 0, 0)
    if os.getppid() == 1:
        return
    from llama_cpp import Llama

    def emit(data):
        print(json.dumps(data, ensure_ascii=False), flush=True)

    name = sys.argv[2]
    model = Llama(
        model_path=str(ROOT / ("reason.gguf" if name == REASON else "qwen.gguf")),
        chat_format="chatml",
        n_ctx=WINDOW,
        n_batch=512,
        # Leave room for the video engine that stays resident on the 4090.
        n_gpu_layers=(-1 if name == REASON else 39) if sys.argv[1] == "gpu" else 0,
        n_threads=4,
        n_threads_batch=8,
        verbose=False,
    )

    emit({"ready": True})
    for line in sys.stdin:
        try:
            request = json.loads(line)
            request["messages"] = fit_prompt(
                request["messages"],
                lambda text: len(model.tokenize(text.encode(), add_bos=False)),
                WINDOW - request["max_tokens"] - 256,
            )
            result = (
                reasoning_completion(model, request)
                if name == REASON
                else model.create_chat_completion(model=name, **request)
            )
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
        self.name = None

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

    async def load(self, name):
        device = "cpu" if self.busy() else "gpu"
        if (
            self.name == name
            and self.device == device
            and self.proc
            and self.proc.returncode is None
        ):
            return self.proc
        await self.stop()
        self.device = device
        self.name = name
        env = dict(os.environ, PYTHONPATH=str(ROOT / "packages"))
        if device == "cpu":
            env["CUDA_VISIBLE_DEVICES"] = ""
        self.proc = p = await asyncio.create_subprocess_exec(
            sys.executable,
            str(Path(__file__).resolve()),
            device,
            name,
            env=env,
            stdin=-1,
            stdout=-1,
            stderr=asyncio.subprocess.DEVNULL,
            limit=1048576,
        )
        if not json.loads(await asyncio.wait_for(p.stdout.readline(), 75)).get("ready"):
            raise RuntimeError("Qwen3-Coder startup failed")
        return p

    async def generate(self, data):
        async with self.lock:
            complete = False
            try:
                async with asyncio.timeout(900):
                    p = await self.load(data.pop("model", MODEL))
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


async def progress_stream(source):
    """Keep the HTTP proxy alive during model loads and long prompt processing."""
    events = asyncio.Queue(maxsize=8)

    async def pump():
        async for item in source:
            await events.put(item)
        await events.put(None)

    task = asyncio.create_task(pump())
    try:
        yield ": connected\n\n"
        while True:
            try:
                item = await asyncio.wait_for(events.get(), 10)
            except asyncio.TimeoutError:
                if task.done():
                    await task
                    break
                yield ": waiting\n\n"
                continue
            if item is None:
                break
            yield "data: " + json.dumps(item) + "\n\n"
        yield "data: [DONE]\n\n"
    finally:
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)
        await source.aclose()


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
        if not (ROOT / "qwen-ready").exists():
            raise HTTPException(503, "Qwen3-Coder is starting")

    @public.get("/v1/models")
    async def models(request: Request):
        auth(request)
        return {
            "object": "list",
            "data": [
                {"id": name, "object": "model", "created": 0, "owned_by": "fewzen"}
                for name in (MODEL, REASON)
                if name == MODEL or (ROOT / "reason-ready").exists()
            ],
        }

    @public.post("/v1/chat/completions")
    async def chat_completion(request: Request):
        auth(request)
        raw = bytearray()
        async for chunk in request.stream():
            if len(raw) + len(chunk) > 4194304:
                raise HTTPException(413)
            raw.extend(chunk)
        try:
            req = json.loads(raw)
        except ValueError:
            raise HTTPException(400, "Invalid JSON")
        if not isinstance(req, dict) or req.get("model") not in (
            MODEL,
            REASON,
            "deepseek-r1",
        ):
            raise HTTPException(400, "Use qwen3-coder or qwen3-14b")
        if req["model"] == REASON and not (ROOT / "reason-ready").exists():
            raise HTTPException(503, "Reasoning model is still installing")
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
        data["model"] = REASON if req["model"] == REASON else MODEL
        if chat.lock.locked():
            raise HTTPException(
                429, "Chat busy. Retry shortly.", headers={"Retry-After": "2"}
            )
        if data.get("stream"):
            return StreamingResponse(
                progress_stream(chat.generate(data)),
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
