"""Check lip occlusion and the effect of tongue cues on a rendered phrase."""

import json
import subprocess

import cv2
import numpy as np

from oral import Mouth, contacts, lab, UPPER, LOWER

pcm = subprocess.check_output(
    [
        "ffmpeg",
        "-v",
        "error",
        "-i",
        str(lab / "samples/thursday.wav"),
        "-ar",
        "16000",
        "-ac",
        "1",
        "-f",
        "f32le",
        "-",
    ]
)
audio = np.frombuffer(pcm, dtype="<f4")
phones = json.loads((lab / "samples/thursday.phones.json").read_text())
cues = contacts(audio, phones)
assert len(cues) == (len(audio) + 639) // 640
assert cues.max(axis=0).min() > 0.4
assert not contacts(audio, []).any()
m = Mouth()
for name in ("business", "studio", "relaxed"):
    cap = cv2.VideoCapture(str(lab / f"{name}-thursday-performance.mp4"))
    closed = changed = tips = 0
    for cue in cues:
        ok, im = cap.read()
        assert ok
        crop = im[:512, 256:768].copy()
        points = m.mesh(crop)
        assert points is not None
        m.anchor = None
        altered = m.apply(crop.copy(), cue)
        diff = np.any(crop != altered, axis=2)
        if points[14, 1] - points[13, 1] < 1.6:
            closed += 1
            assert not diff.any()
        if diff.any():
            changed += 1
            y, x = np.where(diff)
            for ids, sign in [(UPPER, 1), (LOWER, -1)]:
                edge = points[ids]
                assert np.all(
                    sign * (y - np.interp(x, edge[:, 0], edge[:, 1])) >= -1e-3
                )
        if cue[0] > 0.5:
            m.anchor = None
            plain = m.apply(crop.copy())
            tips += int(np.any(altered != plain))
    cap.release()
    print(
        name,
        "closed frames",
        closed,
        "visible interior",
        changed,
        "frames affected by th",
        tips,
    )
    assert closed and changed > len(cues) * 0.25 and tips
