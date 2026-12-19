"""Reproject full-shot diffusion motion onto the original Business appearance."""

import cv2
import numpy as np
import torch
from scipy.ndimage import gaussian_filter1d
from continuous import resample
import render as lp


def driver(folder):
    video = cv2.VideoCapture(str(folder / "diffusion.mp4"))
    images = []
    try:
        if abs(video.get(cv2.CAP_PROP_FPS) - 25) > 0.01:
            raise ValueError("Expected the 25 Hz V3 diffusion run")
        while True:
            ok, frame = video.read()
            if not ok:
                break
            # Same field as Director.portrait's 512px crop within the 576px square.
            if frame.shape[:2] != (384, 384):
                raise ValueError("Expected the 384px V3 diffusion run")
            images.append(
                cv2.resize(
                    frame[:341, 21:362, ::-1], (256, 256), interpolation=cv2.INTER_AREA
                )
            )
    finally:
        video.release()
    if not images:
        raise ValueError("Diffusion run has no frames")
    model = lp.model("motion_extractor", lp.MotionExtractor)
    poses = []
    for i in range(0, len(images), 8):
        x = (
            torch.tensor(np.stack(images[i : i + 8]), device=lp.device)
            .permute(0, 3, 1, 2)
            .float()
            / 255
        )
        poses.append(model(x))
    return {k: torch.cat([p[k] for p in poses]).cpu() for k in poses[0]}


@torch.inference_mode()
def transfer(folder, info, count):
    motion = driver(folder)
    if abs(len(motion["exp"]) - count * 25 / 30) > 1.5:
        raise ValueError("Driver does not match the narration duration")
    t = np.arange(count) * 25 / 30
    src = {k: torch.from_numpy(v) for k, v in info.items()}

    def delta(values, sigma=0.65):
        filtered = gaussian_filter1d(values.numpy(), sigma, axis=0)
        return torch.from_numpy(resample(filtered - filtered[:3].mean(axis=0), t))

    angles = [lp.headpose_pred_to_degree(src[k]) for k in ("pitch", "yaw", "roll")]
    offsets = [
        delta(lp.headpose_pred_to_degree(motion[k]), 1.3)
        for k in ("pitch", "yaw", "roll")
    ]
    base = lp.get_rotation_matrix(*angles)
    rot = lp.get_rotation_matrix(*(a + b for a, b in zip(angles, offsets)))
    canonical = src["kp"].reshape(1, 21, 3)
    scale = src["scale"].reshape(1, 1, 1)
    exp = src["exp"].reshape(1, 21, 3)
    source = (canonical @ base + exp) * scale
    source[:, :, :2] += src["t"][:, None, :2]
    # Transfer motion only. The reference supplies skull shape and rest expression.
    poses = (canonical @ rot + exp + delta(motion["exp"]).reshape(count, 21, 3)) * scale
    poses[:, :, :2] += (
        src["t"][:, None, :2] + delta(motion["t"], 1.2)[:, None, :2] * 0.55
    )
    stitch = lp.model("eye", lp.StitchingRetargetingNetwork, "stitching")
    features = torch.cat((source.flatten(1).expand(count, -1), poses.flatten(1)), dim=1)
    correction = stitch(features.to(lp.device)).cpu()
    poses += correction[:, :-2].reshape_as(poses)
    poses[:, :, :2] += correction[:, None, -2:]
    # Only approximate the torso. Follow the driver's low-frequency movement.
    body = np.zeros((count, 7), dtype="f")
    body[:, 0] = np.tanh(delta(motion["t"], 4)[:, 0].numpy() * 12)
    body[:, 1] = np.tanh(delta(motion["scale"], 4).flatten().numpy() * 10)
    body[:, 4] = np.tanh(offsets[1].flatten().numpy() / 10)
    if not torch.isfinite(poses).all():
        raise ValueError("Invalid pose")
    return source.numpy(), poses.numpy(), body
