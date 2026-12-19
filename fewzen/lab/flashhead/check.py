"""Check the Mac VAE kernels and the encoded frame sequence with a synthetic signal."""

import sys
import tempfile
import wave
from pathlib import Path

import cv2
import numpy as np
import torch
from render import BLOCK, CACHE, SAMPLES, STRIDE, read_audio, write_video
from vae_metal import pack


@torch.inference_mode()
def check_layers() -> None:
    """Compare to CPU at full crop width, including the bottom of each plane."""
    sys.path.insert(0, str(CACHE / "flash-mac"))
    from flash_head.wan.modules.vae import CausalConv3d

    torch.manual_seed(45)
    for size, step, depth, past in [
        (384, 1, 1, 0),
        (96, 1, 4, 1),
        (96, 1, 4, 2),
        (48, 2, 5, 0),
    ]:
        layer = CausalConv3d(3, 4, 3, stride=(step, 1, 1), padding=int(step == 1))
        x = torch.randn(1, 3, depth, size, size)
        prev = torch.randn(1, 3, past, size, size) if past else None
        expected = layer(x, prev)
        layer.to(device="mps", dtype=torch.bfloat16)
        pack(layer)
        actual = layer(
            x.to(layer.weight), prev.to(layer.weight) if prev is not None else None
        )
        torch.testing.assert_close(
            actual.cpu().float(), expected, atol=0.025, rtol=0.01
        )


def check_sequence() -> None:
    """Detect dropped or replayed frames at both overlaps and at the audio tail."""
    with tempfile.TemporaryDirectory() as folder:
        audio = Path(folder) / "sample.wav"
        video = Path(folder) / "out.mp4"
        with wave.open(str(audio), "wb") as wav:
            wav.setparams((1, 2, 16000, 0, "NONE", "NONE"))
            wav.writeframes(bytes(2 * (SAMPLES * 51 + 1)))
        _, count, blocks = read_audio(audio)
        # Adjacent blocks overlap by five frames. Encode their absolute
        # time as grayscale and recover it from the centre of the movie.
        chunks = (
            np.arange(i * STRIDE, i * STRIDE + BLOCK, dtype=np.uint8)[
                :, None, None, None
            ]
            * np.full((1, 8, 8, 3), 4, np.uint8)
            for i in range(blocks)
        )
        write_video(video, np.zeros((576, 1024, 3), np.uint8), audio, count, chunks)
        cap = cv2.VideoCapture(str(video))
        values = []
        while True:
            ok, frame = cap.read()
            if not ok:
                break
            values.append(frame[200, 512].mean())
        cap.release()
        np.testing.assert_allclose(values, np.maximum(0, np.arange(52) - 1) * 4, atol=3)


if __name__ == "__main__":
    check_sequence()
    check_layers()
    sys.stdout.write(
        "Frame order, overlap, audio tail and Metal convolution checks passed.\n"
    )
