"""Fit the local detail predictor from the high-detail decoder and local references."""

import json
import logging
import time

import cv2
import numpy as np
import torch

from flashhead.learn import ROWS
from flashhead.restoration import STORE, WEIGHTS, network

log = logging.getLogger(__name__)
PATCH = 40
STEPS = 1600
BATCH = 24
TEST_POSE = 6
LR_STEP = 1250
COIN, IDENTITY, NOISE = 0.5, 0.12, 0.6


def sources() -> tuple[list, list]:
    """Reserve whole poses and tiles for the synthetic reconstruction check."""
    fit, test = [], []
    with np.load(STORE / "detail-examples.npz", allow_pickle=False) as poses:
        for name in poses:
            for i, pose in enumerate(poses[name]):
                target = test if i % 8 == TEST_POSE else fit
                target.extend([pose, pose[100:186, 46:178], pose[104:182, 48:176]])
            photo = cv2.imread(str(STORE.parent / f"{name}-source.png"))
            fit.append(photo[152:376, 400:624])
    sheet = cv2.imread(str(STORE / "sheet.png"))
    for i in range(32):
        y = ROWS[i // 4]
        x = round(i % 4 * 324.5)
        tile = sheet[y : y + 140, x : x + 324]
        for width in (104, 138, 172):
            scaled = cv2.resize(
                tile, (width, round(width * 140 / 324)), interpolation=cv2.INTER_AREA
            )
            (test if i % 8 == 1 else fit).extend([scaled] * 2)
    return fit, test


def patches(
    photos: list, n: int, device: str, seed: int
) -> tuple[torch.Tensor, torch.Tensor]:
    """Corrupt known sharp targets with mild blur and subpixel resizing."""
    rng = np.random.default_rng(seed)
    pairs = np.empty((n, 2, PATCH, PATCH, 3), dtype=np.uint8)
    for k in range(n):
        src = photos[rng.integers(len(photos))]
        y = rng.integers(src.shape[0] - PATCH + 1)
        x = rng.integers(src.shape[1] - PATCH + 1)
        full = src[y : y + PATCH, x : x + PATCH].copy()
        if rng.random() < COIN:
            full = cv2.flip(full, 1)
        sigma = rng.uniform(0.3, 1.45)
        degraded = cv2.GaussianBlur(full, (9, 9), sigma)
        if rng.random() < COIN:
            dim = rng.integers(22, 39)
            degraded = cv2.resize(
                cv2.resize(degraded, (dim, dim), interpolation=cv2.INTER_AREA),
                (PATCH, PATCH),
                interpolation=cv2.INTER_CUBIC,
            )
        if rng.random() < IDENTITY:
            degraded = full.copy()
        if rng.random() < NOISE:
            degraded = np.clip(
                degraded.astype("f")
                + rng.normal(0, rng.uniform(0, 0.9), full.shape)
                + 0.5,
                0,
                255,
            ).astype(np.uint8)
        pairs[k] = degraded, full
    data = torch.from_numpy(pairs).float().to(device)
    inp, target = data.unbind(1)
    return ((inp - 128) / 64).permute(0, 3, 1, 2), ((target - inp) / 16).permute(
        0, 3, 1, 2
    )


def train() -> None:
    """Train on this computer and store only local weights and diagnostics."""
    started = time.perf_counter()
    torch.manual_seed(217)
    torch.set_num_threads(4)
    device = "mps" if torch.backends.mps.is_available() else "cpu"
    fit, test = sources()
    x, y = patches(fit, 4900, device, 111)
    tx, ty = patches(test, 500, device, 829)
    model = network().to(device)
    opt = torch.optim.AdamW(model.parameters(), lr=0.002)
    for step in range(STEPS):
        if step == LR_STEP:
            opt.param_groups[0]["lr"] = 0.00055
        idx = torch.randint(len(x), (BATCH,), device=device)
        diff = (model(x[idx]) - y[idx])[:, :, 5:-5, 5:-5]
        # Reduce halos on large edges and retain narrow creases.
        loss = (
            torch.sqrt(diff.square() + 0.001).mean()
            + 0.10 * torch.diff(diff, dim=3).abs().mean()
        )
        opt.zero_grad(set_to_none=True)
        loss.backward()
        opt.step()
        if step % 200 == 0:
            log.info(
                "Step %d · loss %.5f · %.1f s",
                step,
                loss.item(),
                time.perf_counter() - started,
            )
    with torch.inference_mode():
        model.eval()
        err = (torch.cat([model(a) for a in tx.split(BATCH)]) - ty)[:, :, 5:-5, 5:-5]
        initial = ty[:, :, 5:-5, 5:-5]
        mae = float(err.abs().mean()) * 16
        base = float(initial.abs().mean()) * 16
        if not mae < base:
            message = "Restoration failed the held-out reconstruction test"
            raise ValueError(message)
        metrics = {
            "steps": STEPS,
            "backend": device,
            "patches": len(x),
            "test_patches": len(tx),
            "input_mae": base,
            "prediction_mae": mae,
            "seconds": round(time.perf_counter() - started, 2),
        }
        log.info("%s", metrics)
    temp = WEIGHTS.with_suffix(".tmp")
    torch.save(model.cpu().state_dict(), temp)
    temp.replace(WEIGHTS)
    (STORE / "restoration.json").write_text(json.dumps(metrics, indent=2))


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO, format="%(message)s")
    train()
