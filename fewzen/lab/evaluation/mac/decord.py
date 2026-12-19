"""OpenCV adapter for THEval's RGB batch reads on arm64 Macs without Decord.

Only added to PYTHONPATH for THEval scripts. Decode every frame once, same
as their get_batch(range(len(reader))) path. Never seek compressed video.
"""

from typing import NamedTuple

import cv2
import numpy as np


class Batch(NamedTuple):
    """Expose the single conversion used by the upstream loaders."""

    data: np.ndarray

    def asnumpy(self) -> np.ndarray:
        """Return THWC uint8 frames in RGB order."""
        return self.data


def cpu(index: int = 0) -> int:
    """THEval requests CPU index zero."""
    if index != 0:
        raise ValueError(index)
    return index


class VideoReader:
    """Minimal sequential video reader used only by the pinned metrics."""

    def __init__(self, path: str, *, ctx: int) -> None:
        """Load one short video and preserve its native rate."""
        if ctx != cpu():
            raise ValueError(ctx)
        cap = cv2.VideoCapture(path)
        try:
            self.fps = cap.get(cv2.CAP_PROP_FPS)
            count = int(cap.get(cv2.CAP_PROP_FRAME_COUNT))
            if count <= 0 or self.fps <= 0:
                raise ValueError(path)
            frames = []
            for _ in range(count):
                ok, bgr = cap.read()
                if not ok:
                    raise OSError(path)
                frames.append(cv2.cvtColor(bgr, cv2.COLOR_BGR2RGB))
            self.frames = np.stack(frames)
        finally:
            cap.release()

    def __len__(self) -> int:
        """Return decoded frame count."""
        return len(self.frames)

    def get_avg_fps(self) -> float:
        """Return the average frame rate."""
        return self.fps

    def get_batch(self, indices: range) -> Batch:
        """Return the full video requested by THEval."""
        if indices != range(len(self)):
            raise ValueError(indices)
        return Batch(self.frames)
