"""Regression checks for the cloud queue. No model or GPU needed."""

import asyncio
import unittest
from contextlib import chdir
from tempfile import TemporaryDirectory
from unittest.mock import AsyncMock, patch

import httpx
import jobs
import numpy as np
from fastapi import FastAPI
from jobs import abrupt, phrases, speech, split


class QueueAudio(unittest.IsolatedAsyncioTestCase):
    def test_portrait(self):
        from io import BytesIO
        from PIL import Image

        def picture(size, fmt):
            buf = BytesIO()
            Image.new("RGB", size).save(buf, format=fmt)
            return jobs.base64.b64encode(buf.getvalue()).decode()

        valid = picture((640, 640), "JPEG")
        self.assertEqual(
            jobs.scene_image({"portrait": valid}, b"pcm"), jobs.base64.b64decode(valid)
        )
        self.assertIsNone(jobs.scene_image({}, None))
        for data in (
            picture((640, 640), "PNG"),
            picture((20, 40), "JPEG"),
            "",
            "!",
            "A" * 700001,
            None,
        ):
            with self.assertRaises(jobs.HTTPException):
                jobs.scene_image({"portrait": data}, b"pcm")
        with self.assertRaises(jobs.HTTPException):
            jobs.scene_image({"portrait": valid}, None)

    def test_supplied_narration(self):
        pcm = bytes(32000)
        req = dict(
            video=True, profile="wide", pcm16=jobs.base64.b64encode(pcm).decode()
        )
        self.assertEqual(jobs.narration_pcm(req), pcm)
        for value in ("a", "@@@", "", "A" * 1280004, 0):
            with self.assertRaises(jobs.HTTPException):
                jobs.narration_pcm({**req, "pcm16": value})
        with self.assertRaises(jobs.HTTPException):
            jobs.narration_pcm({**req, "profile": "classic"})

    async def test_wide_api(self):
        app = FastAPI()
        with (
            TemporaryDirectory() as temp,
            chdir(temp),
            patch.object(jobs, "wide_available", return_value=True),
            patch.object(jobs, "studio_root", jobs.Path(temp)),
        ):
            jobs.Path("ready").touch()
            busy, worker = jobs.install(app, "test", None, None, lambda: False)
            try:
                async with httpx.AsyncClient(
                    transport=httpx.ASGITransport(app=app),
                    base_url="http://test",
                    headers={"Authorization": "Bearer test"},
                ) as client:
                    legacy = dict(video=True, profile="wide", text="Hello.")
                    self.assertEqual((await client.post("/jobs", json=legacy)).status_code, 422)
                    req = dict(video=True, profile="wide", pcm16=jobs.base64.b64encode(bytes(32000)).decode())
                    self.assertTrue((await client.get("/jobs")).json()["wide"])
                    for override in [{"profile": "classic"}, {"engine": "3d"}]:
                        response = await client.post("/jobs", json={**req, **override})
                        self.assertEqual(response.status_code, 422)
                        self.assertIn("disabled", response.json()["detail"])
                    for z in [0.5, 1.4, True, "1.2"]:
                        self.assertEqual(
                            (
                                await client.post("/jobs", json={**req, "zoom": z})
                            ).status_code,
                            422,
                        )
                    req.update(zoom=1.27, requestId="a" * 32)
                    result = await client.post("/jobs", json=req)
                    repeat = await client.post("/jobs", json=req)
                    self.assertEqual(repeat.json()["id"], result.json()["id"])
                    self.assertEqual(len((await client.get("/jobs")).json()["jobs"]), 1)
                    self.assertEqual(result.status_code, 202)
                    self.assertEqual(result.json()["zoom"], 1.27)
                    self.assertTrue(busy())
                    await client.delete("/jobs/" + result.json()["id"])
                    self.assertFalse(busy())
            finally:
                worker.cancel()
                await asyncio.gather(worker, return_exceptions=True)

    def test_short_greeting(self):
        script = "Hi, I'm Matthew. Imagine finishing a meeting and finding your follow-up already written."
        self.assertEqual(list(phrases(split(script))), [script])

    def test_boundaries(self):
        text = "Hello. " + "one two three. " * 100
        lines = list(phrases(split(text)))
        self.assertTrue(all(len(line) <= 200 for line in lines))
        self.assertEqual(" ".join(lines), text.strip())

    async def test_cut_with_silent_padding(self):
        x = (6000 * np.sin(np.arange(24000) * 0.05)).astype("<i2")
        x[-1680:] = 0
        self.assertTrue(abrupt(x))
        clean = x.copy()
        clean[-4080:-1680] = clean[-4080:-1680] * np.linspace(1, 0, 2400) ** 2
        self.assertFalse(abrupt(clean))
        client = AsyncMock()
        client.post.side_effect = [
            httpx.Response(
                200,
                request=httpx.Request("POST", "http://test/speak"),
                content=v.tobytes(),
            )
            for v in (x, clean)
        ]
        result = await speech(client, "Hi, I'm Matthew.")
        self.assertEqual(client.post.await_count, 2)
        self.assertEqual(result[192:], clean.tobytes()[192:])


if __name__ == "__main__":
    unittest.main()
