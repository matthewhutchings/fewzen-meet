"""Bake neural speech poses once so playback needs only a browser."""

from pathlib import Path
import sys
import cv2
import torch


def bake(name, src, pose, lip, blink, stitch, features, warp, decode):
    target = Path(__file__).resolve().parents[2] / ".fewzen-avatar/lab" / name
    target.mkdir(exist_ok=True)
    shapes = [
        (0, 0, 0),
        (0.1, 0, 0),
        (0.24, 0, 0),
        (0.44, 0, 2),
        (0.15, 5, 0),
        (0.17, 0, 14),
        (0.29, 0, 18),
    ]
    poses = [
        (0, 0, 0, 0, 0),
        (0.55, 1.25, 0.4, 0, 1),
        (-0.85, -1.25, -0.4, 0, -2),
        (1.35, -0.3, 0.12, 0, 0),
        (0, 0, 0, 1, 0),
        (0, 0, 0, 0.55, 0),
        (2.8, -0.55, 0.22, 0, 0),
        (-1.15, 0, 0.2, 0, -3),
    ]
    for i, (dp, dy, dr, close, brow) in enumerate(poses):
        for j, (gap, spread, rounding) in enumerate(shapes):
            dest = pose(dp, dy, dr)
            correction = stitch(torch.cat([src.flatten(1), dest.flatten(1)], 1))
            dest += correction[:, :-2].view_as(src) + blink * close
            dest[:, :, :2] += correction[:, None, -2:]
            if gap:
                delta = lip(
                    torch.cat([src.flatten(1), src.new_tensor([[0.0, gap]])], 1)
                )
                dest += delta.view_as(src)
            dest[:, 20, 1:3] -= spread * 0.001
            dest[:, 14, 1] += (rounding - spread) * 0.001
            dest[:, 17, 2] -= rounding * 0.00065
            dest[:, 1, 1] += brow * 0.001
            dest[:, 2, 1] -= brow * 0.001
            out = decode(warp(features, dest, src)["out"])
            image = (out[0].permute(1, 2, 0).cpu().numpy()[:, :, ::-1] * 255).astype(
                "uint8"
            )
            cv2.imwrite(str(target / f"{i}-{j}.png"), image)
        print(name, i, flush=True)
        if "proof" in sys.argv:
            return
