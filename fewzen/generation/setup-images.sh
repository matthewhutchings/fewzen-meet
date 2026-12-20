#!/bin/bash
# Run from the repository root on Apple Silicon. Only model files and packages use the network.
set -euo pipefail
umask 077
home=.fewzen-avatar/images
if [ ! -x "$home/venv/bin/python" ]; then uv venv --python 3.12 "$home/venv"; fi
uv pip install --python "$home/venv/bin/python" mflux==0.25.0
HF_HUB_DISABLE_TELEMETRY=1 HF_HUB_DISABLE_XET=1 "$home/venv/bin/python" -u - "$home" <<'PY'
from pathlib import Path
import hashlib,sys
from huggingface_hub import snapshot_download, model_info

home = Path(sys.argv[1])
repo = "mflux-community/flux2-klein-4b-mflux-q8"
rev = "755dc213d6767d4a4eae9291dd3f6e829454177e"
model = home / "klein-4b-q8"
snapshot_download(repo, revision=rev, local_dir=model, max_workers=4)
for f in model_info(repo, revision=rev, files_metadata=True).siblings:
    if f.lfs:
        with (model / f.rfilename).open("rb") as src:
            if hashlib.file_digest(src, "sha256").hexdigest() != f.lfs.sha256:
                raise RuntimeError("Invalid weights in " + f.rfilename)
        print("Verified", f.rfilename)
(model / ".ready").write_text(rev)
PY
