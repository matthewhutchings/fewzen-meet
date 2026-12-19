"""Sample local high-detail expressions for fitting the small restoration filter."""

import logging
import subprocess

import numpy as np
from accelerate import Detail
from oral import lab, speech_cues
from performance import Director, Portrait

from flashhead.appearance import LearnedMouth
from flashhead.render import FFMPEG

STORE = lab / "mouth-model"
log = logging.getLogger(__name__)


def examples(pipeline: Detail, director: Director, name: str) -> np.ndarray:
    """Sample new poses from two lines excluded from the comparison."""
    samples = []
    mouth = LearnedMouth(adaptive=True)
    for line in ("fable-1", "fable-2"):
        path = lab / "samples" / f"{line}.wav"
        pcm = subprocess.check_output(  # noqa: S603 - local fixed sample
            [
                FFMPEG,
                "-v",
                "error",
                "-i",
                str(path),
                "-ar",
                "16000",
                "-ac",
                "1",
                "-f",
                "f32le",
                "-",
            ]
        )
        audio = np.frombuffer(pcm, "<f4")
        bg, volume, source, poses, eyes = director.direct(name, audio)
        portrait = Portrait(bg)
        poses, _ = mouth.motion(source, poses, audio, speech_cues(path))
        indices = np.linspace(1, len(poses) - 2, 16).round().astype(int)
        sequence = pipeline.frames(volume, source, poses[indices], eyes[indices])
        # Keep the full decoder's natural lip outlines, without the oral layer.
        samples.extend(
            portrait.patch(frame)[152:376, 144:368].copy() for frame in sequence
        )
        log.info("%s %s · %d poses", name, line, len(indices))
    return np.stack(samples)


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO, format="%(message)s")
    engine, controls = Detail(), Director()
    training = {
        name: examples(engine, controls, name)
        for name in ("business", "studio", "relaxed")
    }
    np.savez(STORE / "detail-examples.npz", **training)
