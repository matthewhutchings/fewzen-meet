"""Measure a synthetic microphone turn through the actual loopback server."""

import base64, json, sys, time, urllib.request
from pathlib import Path
import numpy as np
from statistics import median

url = sys.argv[1].rstrip("/")
if not url.startswith("http://127.0.0.1:") or not url.split(":")[-1].isdigit():
    raise ValueError("Expected a local studio URL")
lab = Path(__file__).resolve().parents[2] / ".fewzen-avatar/lab"


def post(route, data):
    req = urllib.request.Request(url + route, data=data, headers={"Origin": url})
    return urllib.request.urlopen(req, timeout=65)


def turn(voice, index):
    wave = (lab / f"samples/fable-{index}.wav").read_bytes()
    t = time.perf_counter()
    text = post("/listen", wave).read().decode()
    a = time.perf_counter()
    answer = (
        post("/ask", json.dumps(dict(question=text, history=[])).encode())
        .read()
        .decode()
    )
    b = time.perf_counter()
    with post(
        "/speak", json.dumps(dict(text=answer, voice=voice, speed=1)).encode()
    ) as audio:
        times = []
        n = 0
        onset = None
        for line in audio:
            x = json.loads(line)
            s = np.frombuffer(base64.b64decode(x["audio"]), dtype="<f4")
            times.append(time.perf_counter() - n / 24000)
            active = np.flatnonzero(abs(s) > 0.009)
            if onset is None and len(active):
                onset = (n + active[0]) / 24000
            n += len(s)
    ready = max(times) + onset
    return dict(
        listen=round((a - t) * 1000),
        think=round((b - a) * 1000),
        voice=round((ready - b) * 1000),
        total=round((ready - t) * 1000),
        answer=answer,
    )


stats = {}
for v in ["daniel", "aiden"]:
    print("warm-up", v, turn(v, 0), flush=True)
    runs = [turn(v, i) for i in range(3)]
    stats[v] = {"runs": runs, "median": median(r["total"] for r in runs)}
    print(v, stats[v], flush=True)
(lab / "turns.json").write_text(json.dumps(stats, indent=2))
