"""Paired neural renders. Keep the decoder, camera, narration and source fixed."""

import sys
import time
from pathlib import Path
from contextlib import closing

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "lab"))
import continuous as c


def render(folder, mode):
    start = time.monotonic()
    path = folder / "narration.wav"
    audio, spans, phones = c.load_track(path, folder / "timing.json")
    name = "business"
    director = c.Director(film_mouth=True)
    renderer = c.Bust(name, upper_body=True)
    with closing(c.Detail()) as pipe:
        if mode == "detail":
            mouth = c.StableMouth(name)
            controls = c.plan(name, audio, spans, phones, 30, director, mouth, True)
            frames = c.faces(pipe, mouth, controls)
            body = controls[-1]
        elif mode == "hybrid":
            from transfer import transfer

            _, info, volume = director.portrait(name)
            n = round(len(audio) * 30 / 16000)
            source, poses, body = transfer(folder, info, n)
            eyes = np.zeros((n, 3), "f")
            # Eyelids and mouth are already encoded in the predicted 3D landmarks.
            frames = pipe.frames(volume, source, poses, eyes)
        else:
            raise ValueError(mode)
        c.write_video(folder / (mode + ".mp4"), path, renderer, frames, body, 30)
    print(f"elapsed {time.monotonic() - start:.3f}")


if __name__ == "__main__":
    render(Path(sys.argv[1]).resolve(), sys.argv[2])
