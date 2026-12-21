"""Package only the pinned runtime, Ming reference 013 and a per-pod secret."""
import io
import json
import subprocess
import sys
import tarfile
from pathlib import Path

root = Path(__file__).resolve().parents[2]
src = root / ".fewzen-avatar/matthew/ming/source"
data = root / "matthew-ai-voice-training-upload"
revision = "c88c023ea6ccc08fd1e7a1d289cb6246c21deff1"
files = ["audio_tokenizer", "fm", "frontend", "configuration_bailingmm.py",
         "modeling_bailingmm.py", "ming_tts.py", "prompt_contract.py",
         "spkemb_extractor.py", "tts_tasks.py", "LICENSE"]
source = subprocess.check_output(["git", "-C", str(src), "archive", "--prefix=source/", revision, *files])
name = "clips/matthew-013.wav"
clip, = [c for c in json.loads((data / "manifest.json").read_text()) if c["file"] == name
         and c["speaker"] == "Matthew Hutchings"]
if not clip["transcript"].strip() or not (data / name).resolve().is_relative_to(data.resolve()):
    raise ValueError("Missing approved reference")
with tarfile.open(fileobj=sys.stdout.buffer, mode="w|gz") as out:
    def put(name, content):
        entry = tarfile.TarInfo(name)
        entry.size = len(content)
        entry.mode = 0o600
        out.addfile(entry, io.BytesIO(content))

    with tarfile.open(fileobj=io.BytesIO(source)) as archive:
        for item in archive:
            if item.isfile() and (item.name.endswith(".py") or item.name.endswith("/LICENSE")):
                put(item.name, archive.extractfile(item).read())
    for script in ["ming_live.py", "pod_server.py", "pod_setup.sh"]:
        put(script, (root / "fewzen/v3" / script).read_bytes())
    put("ming.pins", (root / "fewzen/lab/ming.pins").read_bytes())
    put("reference.wav", (data / name).read_bytes())
    put("reference.txt", clip["transcript"].strip().encode())
    put("secret", sys.stdin.buffer.read())
