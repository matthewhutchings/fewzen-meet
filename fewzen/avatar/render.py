"""Render personal, silent loops from the three known portrait compositions."""

import math
import os
import subprocess
import sys
from pathlib import Path

os.environ.setdefault("PYTORCH_ENABLE_MPS_FALLBACK", "1")
import cv2
import numpy as np
import torch
import yaml

root = Path(__file__).resolve().parents[2]
cache = root / ".fewzen-avatar"
repo = cache / "LivePortrait"
sys.path.insert(0, str(repo))
from src.modules.appearance_feature_extractor import AppearanceFeatureExtractor
from src.modules.motion_extractor import MotionExtractor
from src.modules.spade_generator import SPADEDecoder
from src.modules.stitching_retargeting_network import StitchingRetargetingNetwork
from src.modules.warping_network import WarpingNetwork
from src.utils.camera import get_rotation_matrix, headpose_pred_to_degree

device = "mps" if torch.backends.mps.is_available() else "cpu"
torch.set_num_threads(5)
# Native MPS 5D grid sampling produced striped frames on the M1 Max.
if device == "mps":
    grid_sample = torch.nn.functional.grid_sample

    def cpu_grid(x: torch.Tensor, grid: torch.Tensor, **kw: object) -> torch.Tensor:
        """Run the unsupported grid operation on CPU."""
        return grid_sample(x.cpu(), grid.cpu(), **kw).to(device)

    torch.nn.functional.grid_sample = cpu_grid
config = yaml.safe_load((repo / "src/config/models.yaml").read_text())["model_params"]
portraits = {
    "relaxed": ("Relaxed natural portrait in warm daylight-2.png", 103, 1.25),
    "business": ("Polished business headshot in modern office-1.png", 22, 0.85),
    "studio": ("AI Consultant Portrait in Modern Studio-3.png", 0, 1.05),
}


def model(
    name: str, cls: type[torch.nn.Module], part: str | None = None
) -> torch.nn.Module:
    """Restore one local checkpoint with safe tensor loading."""
    weights = torch.load(
        cache / "models" / (name + ".pth"), map_location="cpu", weights_only=True
    )
    if part:
        params = config["stitching_retargeting_module_params"][part]
        weights = weights[
            {
                "eye": "retarget_eye",
                "lip": "retarget_mouth",
                "stitching": "retarget_shoulder",
            }[part]
        ]
    else:
        params = config[name + "_params"]
    net = cls(**params)
    net.load_state_dict({k.removeprefix("module."): v for k, v in weights.items()})
    return net.eval().to(device)


@torch.inference_mode()
def render() -> None:
    """Load the six networks once and render the three cropped portraits."""
    appearance = model("appearance_feature_extractor", AppearanceFeatureExtractor)
    motion = model("motion_extractor", MotionExtractor)
    warp = model("warping_module", WarpingNetwork)

    decode = model("spade_generator", SPADEDecoder)
    eye = model("eye", StitchingRetargetingNetwork, "eye")
    lip = model("eye", StitchingRetargetingNetwork, "lip")
    stitch = model("eye", StitchingRetargetingNetwork, "stitching")

    def render_one(name: str, file: str, top: int, gain: float) -> None:
        image = cv2.imread(str(root / file))[top : top + 1122]
        x = torch.tensor(
            cv2.resize(image, (256, 256))[:, :, ::-1].copy(), device=device
        )
        x = x.permute(2, 0, 1)[None].float() / 255
        features, info = appearance(x), motion(x)
        p, y, r = [headpose_pred_to_degree(info[k]) for k in ("pitch", "yaw", "roll")]

        def pose(dp: float, dy: float, dr: float) -> torch.Tensor:
            rot = get_rotation_matrix(p + dp, y + dy, r + dr)
            points = info["kp"].view(1, -1, 3) @ rot + info["exp"].view(1, -1, 3)
            points = points * info["scale"].view(1, 1, 1)
            points[:, :, :2] += info["t"][:, None, :2]
            return points

        src = pose(0, 0, 0)
        blink = eye(
            torch.cat([src.flatten(1), x.new_tensor([[0.32, 0.32, 0.0]])], 1)
        ).view_as(src)

        def frame(dp: float, dy: float, dr: float, close: float) -> np.ndarray:
            dest = pose(dp, dy, dr)
            correction = stitch(torch.cat([src.flatten(1), dest.flatten(1)], 1))
            dest += correction[:, :-2].view_as(src) + blink * close
            dest[:, :, :2] += correction[:, None, -2:]
            out = decode(warp(features, dest, src)["out"])
            return (out[0].permute(1, 2, 0).cpu().numpy()[:, :, ::-1] * 255).astype(
                np.uint8
            )

        if "speech" in sys.argv:
            from speech_poses import bake

            bake(name, src, pose, lip, blink, stitch, features, warp, decode)
            return

        if "sample" in sys.argv:
            for i, args in enumerate([(0, 0, 0, 0), (7, 0, 0, 1), (-7, 0, 0, 0)]):
                cv2.imwrite(str(cache / f"{name}-sample-{i}.jpg"), frame(*args))
            return
        for action, count in [("nod", 32), ("idle", 144)]:
            target = cache / f"{name}-{action}.mp4"
            print(target, flush=True)
            temp = target.with_suffix(".tmp.mp4")
            with subprocess.Popen(
                [
                    "ffmpeg",
                    "-loglevel",
                    "error",
                    "-y",
                    "-f",
                    "rawvideo",
                    "-pix_fmt",
                    "bgr24",
                    "-s",
                    "512x512",
                    "-r",
                    "20",
                    "-i",
                    "-",
                    "-an",
                    "-c:v",
                    "libx264",
                    "-crf",
                    "15",
                    "-pix_fmt",
                    "yuv420p",
                    "-movflags",
                    "+faststart",
                    str(temp),
                ],
                stdin=subprocess.PIPE,
            ) as proc:
                for i in range(count):
                    t = i / count
                    a = math.tau * t
                    if action == "nod":
                        dp = 6 * math.exp(
                            -(((t - 0.37) / 0.14) ** 2)
                        ) - 1.15 * math.exp(-(((t - 0.65) / 0.14) ** 2))
                        dy, dr, close = 0.65 * math.sin(a), 0, 0
                    else:
                        dp = 0.86 * math.sin(2 * a) + 0.38 * math.sin(3 * a)
                        dy, dr = (
                            2.4 * math.sin(a) + 0.6 * math.sin(3 * a),
                            0.95 * math.sin(2 * a),
                        )
                        close = max(
                            math.exp(-(((i - j) / 1.65) ** 2)) for j in (37, 117)
                        )
                    proc.stdin.write(
                        frame(dp * gain, dy * gain, dr * gain, close).tobytes()
                    )
            if proc.returncode:
                raise RuntimeError("Encoding failed")
            temp.replace(target)

    for name, settings in portraits.items():
        render_one(name, *settings)


if __name__ == "__main__":
    render()
