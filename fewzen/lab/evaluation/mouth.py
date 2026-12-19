"""Run the original THEval mouth crops and MUSIQ network on Apple Silicon."""

import sys
from pathlib import Path

import torch

root = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(root / ".fewzen-avatar/THEval"))
from Video_Quality import mouth_quality  # noqa: E402 - use the verified checkout

if __name__ == "__main__":
    torch.set_num_threads(4)
    if torch.backends.mps.is_available():
        mouth_quality.device = torch.device("mps")
    mouth_quality.main()
