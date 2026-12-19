"""Pack the neural poses into one small texture per identity for local playback."""

import sys
from pathlib import Path
import cv2
import numpy as np
import onnxruntime as ort

avatar = Path(__file__).resolve().parents[1] / "avatar"
sys.path.insert(0, str(avatar))
from widescreen import sets, composite, root, cache

lab = cache / "lab"
opts = ort.SessionOptions()
opts.intra_op_num_threads = 3
model = ort.InferenceSession(
    str(cache / "models/modnet.onnx"), opts, providers=["CPUExecutionProvider"]
)
rooms = cv2.imread(str(avatar / "rooms.png"))
for i, (name, file, top) in enumerate(sets):
    if not (lab / name / "7-6.png").exists():
        continue
    path = lab / f"{name}.jpg"
    if (
        path.exists()
        and path.stat().st_mtime > (lab / name / "7-6.png").stat().st_mtime
    ):
        continue
    render = composite(
        model,
        rooms[i * 384 + 3 : (i + 1) * 384 - 3],
        cv2.imread(str(root / file)),
        top,
        name,
    )
    atlas = np.zeros((8 * 416, 7 * 352, 3), np.uint8)
    for pose in range(8):
        for shape in range(7):
            image = render(cv2.imread(str(lab / name / f"{pose}-{shape}.png")))
            if pose == shape == 0:
                base = image
                cv2.imwrite(
                    str(lab / f"{name}-base.jpg"), base, [cv2.IMWRITE_JPEG_QUALITY, 95]
                )
            tile = image[:416, 336:688].copy()
            weight = np.linspace(1, 0, 36)[:, None, None]
            tile[-36:] = tile[-36:] * weight + base[380:416, 336:688] * (1 - weight)
            atlas[pose * 416 : (pose + 1) * 416, shape * 352 : (shape + 1) * 352] = tile
    cv2.imwrite(str(path), atlas, [cv2.IMWRITE_JPEG_QUALITY, 93])
    print(name, flush=True)
