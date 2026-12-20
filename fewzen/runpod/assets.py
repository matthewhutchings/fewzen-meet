import io
import os
import json
import sys
import tarfile
from pathlib import Path

root = Path("fewzen/three")
with tarfile.open(sys.argv[1], "w:gz", compresslevel=1) as tar:

    def add(name, content):
        if isinstance(content, Path):
            content = content.read_bytes()
        meta = tarfile.TarInfo(name)
        meta.size = len(content)
        meta.mode = 0o600
        tar.addfile(meta, io.BytesIO(content))

    for name in "portrait graphics oral hands skin muscles hair groom speech performance visemes".split():
        add("static/" + name + ".mjs", root / (name + ".mjs"))
    for (
        name
    ) in "classifier mfcc parameters processor ringbuffer training vadgate".split():
        add("static/headaudio/" + name + ".mjs", root / "headaudio" / (name + ".mjs"))
    add("static/headaudio/model-en-mixed.bin", root / "headaudio/model-en-mixed.bin")
    for name in ["three.core.js", "three.module.js"]:
        add("static/" + name, root / "node_modules/three/build" / name)
    add("static/mesh.json", Path(".fewzen-avatar/three-test/mesh.json"))
    add("static/room.png", Path("fewzen/avatar/study.png"))
    for n in [1, 2, 4, 5]:
        (path,) = Path("morematthew").glob(f"*-{n}.png")
        add(f"static/view{n}.png", path)
    details = {}
    for k, f in dict(
        skin="face-macro",
        lids="closed-lids",
        rear="Centered rear view of tousled hair",
        earA="Photorealistic Close-Up of a Male Ear",
        earB="Photorealistic right ear close-up",
        quiff="Screenshot 2026-12-19 at 02.05.21",
        sweep="Screenshot 2026-12-19 at 02.05.30",
    ).items():
        p = Path("morematthew") / (f + ".png")
        if p.exists():
            details[k] = "/detail-" + k + ".png"
            add("static" + details[k], p)
    add("static/details", json.dumps(details).encode())
    if os.environ.get("FEWZEN_BATCH_POD") != "1":
        d = Path("matthew-ai-voice-training-upload")
        (clip,) = [
            c
            for c in json.loads((d / "manifest.json").read_text())
            if c["file"] == "clips/matthew-013.wav" and c["speaker"] == "Matthew Hutchings"
        ]
        add("ref.wav", d / clip["file"])
        add("ref.txt", clip["transcript"].strip().encode())
