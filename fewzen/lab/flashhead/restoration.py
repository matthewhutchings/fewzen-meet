"""Small local residual filter for the registered portrait, in BGR space."""

from pathlib import Path

import cv2
import numpy as np
import torch
from oral import lab, ramp
from torch import nn

STORE = lab / "mouth-model"
WEIGHTS = STORE / "restoration.pt"
WIDTH = 16
TILE = 224


def network() -> nn.Sequential:
    """A fully convolutional local predictor with an 11-pixel receptive field."""
    layers = []
    for i in range(4):
        layers.extend(
            [nn.Conv2d(3 if i == 0 else WIDTH, WIDTH, 3, padding=1), nn.LeakyReLU(0.1)]
        )
    layers.append(nn.Conv2d(WIDTH, 3, 3, padding=1))
    return nn.Sequential(*layers).to(memory_format=torch.channels_last)


class Restoration:
    """Predict only the missing fine detail in a single frame, without ghosting."""

    def __init__(self, path: Path = WEIGHTS) -> None:
        """Load the CPU weights and precompute the boundary falloff."""
        self.model = network()
        self.model.load_state_dict(
            torch.load(path, map_location="cpu", weights_only=True)
        )
        self.model.eval()
        y, x = np.mgrid[:TILE, :TILE].astype("f")
        self.mask = ramp((1 - ((x - 112) / 110) ** 2 - ((y - 112) / 111) ** 2) * 3.6)

    @torch.inference_mode()
    def apply(self, face: np.ndarray) -> np.ndarray:
        """Apply once, after the live decoder, before compression."""
        region = face[152:376, 144:368]
        x = region.astype("f")
        batch = torch.from_numpy((x - 128) / 64).permute(2, 0, 1)[None]
        residual = self.model(batch)[0].permute(1, 2, 0).numpy() * 16
        correction = residual - cv2.GaussianBlur(residual, (13, 13), 2.6)
        # The portrait compositor still applies its usual output sharpening.
        # Leave headroom for that pass, especially at the incisors and pupils.
        strength = 0.72 * self.mask[:, :, None]
        region[:] = np.clip(
            x + strength * np.clip(correction, -32, 32) + 0.5, 0, 255
        ).astype("uint8")
        return face
