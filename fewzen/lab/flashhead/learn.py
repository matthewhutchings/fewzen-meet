"""Fit local oral materials from the calibrated 4 x 8 mouth reference sheet.

Only pixel coordinates and the calibration hash are stored in the repository.
Training data, parameters and baked materials remain in the ignored lab folder.
"""

import argparse
import hashlib
import json
import logging
import time
from pathlib import Path

import cv2
import numpy as np
import torch
from torch import nn

ROOT = Path(__file__).resolve().parents[3]
STORE = ROOT / ".fewzen-avatar/lab/mouth-model"
SHEET = "edd822ba45a586d7e2ab0760b110f8caa6f22ccfd4f21dcde5ca87554fb23da0"
ROWS = (0, 154, 302, 450, 605, 748, 895, 1044)
# Per-tile pixel calibration. Centre seam, top lip, upper cutting edge,
# lower cutting edge, bottom lip, inner width, corner height. Edges are
# measured at the centre. Clipped crowns contribute no fictitious samples.
CALIBRATION = (
    (163, 48, 67, 100, 103, 196, 43),
    (163, 49, 68, 97, 100, 196, 43),
    (162, 50, 71, 90, 92, 194, 44),
    (159, 49, 72, 85, 87, 196, 44),
    (161, 55, 77, 84, 92, 197, 46),
    (162, 55, 77, 83, 88, 194, 46),
    (163, 55, 78, 81, 85, 192, 46),
    (161, 54, 77, 78, 87, 192, 46),
    (160, 38, 66, 85, 102, 192, 38),
    (160, 40, 63, 80, 95, 185, 38),
    (159, 52, 67, 88, 88, 184, 43),
    (158, 53, 65, 83, 83, 184, 43),
    (163, 60, 65, 78, 78, 116, 59),
    (163, 60, 65, 75, 75, 111, 59),
    (162, 59, 59, 74, 74, 90, 58),
    (162, 59, 59, 74, 74, 90, 58),
    (161, 50, 69, 83, 92, 190, 42),
    (161, 50, 68, 81, 88, 191, 42),
    (163, 50, 72, 74, 82, 190, 43),
    (162, 51, 72, 74, 82, 190, 43),
    (164, 62, 70, 83, 83, 153, 56),
    (164, 61, 69, 82, 82, 152, 56),
    (164, 35, 55, 118, 118, 184, 41),
    (164, 35, 57, 117, 117, 184, 41),
    (167, 53, 69, 88, 88, 114, 63),
    (167, 55, 69, 85, 85, 118, 62),
    (166, 51, 70, 81, 86, 161, 52),
    (165, 51, 70, 79, 84, 164, 52),
    (167, 64, 69, 75, 75, 102, 64),
    (166, 64, 69, 74, 74, 99, 64),
    (162, 67, 67, 67, 67, 186, 63),
    (162, 67, 67, 67, 67, 186, 63),
)
# Only for measuring reconstruction under slightly different exposure.
HOLDOUT = {1, 5, 9, 19, 23, 31}
TISSUE = 2
# Segmentation thresholds for this chart, in tile pixels and 8-bit colour.
MAX_SIDE = 0.95
MIN_SPACE = 6
SOFT_TOP, SOFT_BOTTOM = 0.04, 0.98
MIN_RED_EXCESS, MAX_GREEN = 17, 105
NEGATIVE_DEPTH, EDGE_DEPTH, MIN_WHITE = -6, 3, 0.2
FOREGROUND = 0.85
log = logging.getLogger(__name__)


def samples(sheet: np.ndarray, layer: int) -> tuple[np.ndarray, ...]:
    """Register the visible enamel rows and soft tissue in surface coordinates."""
    yy, xx = np.mgrid[:144, :324].astype("f")
    rows = []
    for i, (cx, lip, up, lo, floor, width, corner) in enumerate(CALIBRATION):
        y0, x0 = ROWS[i // 4], round(i % 4 * 324.5)
        tile = sheet[y0 : y0 + 144, x0 : x0 + 324].astype("f")
        b, g, r = cv2.split(tile)
        x = xx - cx
        side = np.abs(x) / (width / 2)
        top = lip + (corner - lip) * side**2
        base = floor - (floor - corner) * side**2.55
        visible = (yy >= top + 0.8) & (yy < base - 0.7) & (side < MAX_SIDE)
        upper = up - 0.00235 * x**2
        lower = lo - 0.00245 * x**2
        if layer == TISSUE:
            # Measure soft tissue between the rows, excluding the lip border.
            end = np.minimum(base, lower) if lo < floor else base
            v = (yy - upper) / np.maximum(end - upper, 1)
            valid = (
                visible
                & (end - upper > MIN_SPACE)
                & (v > SOFT_TOP)
                & (v < SOFT_BOTTOM)
                & (r - g > MIN_RED_EXCESS)
                & (g < MAX_GREEN)
            )
            # Condition on how much tongue/cavity is exposed by the jaw.
            cond = np.full_like(x, min((lo - up) / 54, 1))
            target = np.dstack([tile / 255, np.ones_like(x)])
            weight = np.ones_like(x)
        else:
            if (layer == 0 and lip == up) or (layer == 1 and lo == floor):
                continue
            depth = upper - yy if layer == 0 else yy - lower
            v = depth / 32
            # Exterior negatives teach the cutting edge. Lip-occluded areas are
            # missing data, not black enamel. Discount ambiguous edge colours.
            band = yy < lower - 1 if layer == 0 else yy > upper + 1
            valid = (
                visible
                & band
                & (depth >= NEGATIVE_DEPTH)
                & (np.abs(x) < (84 if layer == 0 else 62))
            )
            white = np.clip((60 - r + g) / 22, 0, 1) * np.clip((g - 56) / 50, 0, 1)
            opaque = np.maximum(white, np.clip((depth - 1.7) / 3, 0, 1))
            valid &= (depth < EDGE_DEPTH) | (white > MIN_WHITE)
            target = np.dstack([tile / 255, opaque])
            weight = 1 + 1.5 * np.exp(-((depth / 3) ** 2))
            cond = np.zeros_like(x)
        if valid.any():
            rows.append(
                np.column_stack(
                    (
                        x[valid] / 90,
                        v[valid],
                        cond[valid],
                        target[valid],
                        weight[valid],
                        np.full(valid.sum(), i),
                    )
                )
            )
    data = np.vstack(rows).astype("f")
    return data[:, :3], data[:, 3:7], data[:, 7:8], data[:, 8]


def features(p: torch.Tensor) -> torch.Tensor:
    """Fourier features retain small tooth gaps without per-frame noise."""
    phase = (
        p[:, :2, None]
        * p.new_tensor(
            [
                [0.5, 1.7, 3.1, 5.8, 9.7, 16.5, 29, 44.3],
                [0.45, 1.2, 2.6, 3.6, 4.9, 6.6, 8.8, 12.3],
            ]
        )
        * np.pi
    )
    return torch.cat((p, phase.sin().flatten(1), phase.cos().flatten(1)), dim=1)


def fit(sheet: np.ndarray, layer: int, device: str, steps: int) -> tuple:
    """Fit one continuous colour and coverage field, then sample it for playback."""
    pos, rgba, weight, ids = samples(sheet, layer)
    val = np.isin(ids, list(HOLDOUT))
    coords = features(torch.from_numpy(pos))
    target = torch.from_numpy(rgba)
    weights = torch.from_numpy(weight)
    x, y, w = [a[~val].to(device) for a in (coords, target, weights)]
    model = nn.Sequential(
        nn.Linear(x.shape[1], 96),
        nn.SiLU(),
        nn.Linear(96, 96),
        nn.SiLU(),
        nn.Linear(96, 64),
        nn.SiLU(),
        nn.Linear(64, 4),
        nn.Sigmoid(),
    ).to(device)
    optimizer = torch.optim.AdamW(model.parameters(), lr=0.004)
    for n in range(steps):
        if n == steps * 4 // 5:
            optimizer.param_groups[0]["lr"] = 0.0009
        idx = torch.randint(len(x), (2048,), device=device)
        expected = y[idx]
        error = (model(x[idx]) - expected).square()
        color = error[:, :3].mean(dim=-1, keepdim=True) * expected[:, 3:].square()
        loss = ((color + error[:, 3:] * 0.42) * w[idx]).mean()
        optimizer.zero_grad(set_to_none=True)
        loss.backward()
        optimizer.step()
        if n % 200 == 0:
            log.info("Surface %d, step %d, training loss %.6f", layer, n, loss.item())
    model.eval().cpu()
    with torch.no_grad():
        # Evaluate foreground colour against a constant-material baseline.
        fg = val & (rgba[:, 3] > FOREGROUND)
        ref = target[fg, :3]
        pred = model(coords[fg])[:, :3]
        baseline = target[(~val) & (rgba[:, 3] > FOREGROUND), :3].mean(0)
        scores = {
            "training_pixels": len(x),
            "held_out_pixels": int(fg.sum()),
            "mean_error": round(float((ref - pred).abs().mean()) * 255, 2),
            "constant_error": round(float((ref - baseline).abs().mean()) * 255, 2),
        }
        log.info("Surface %s evaluation %s", layer, scores)
        probes = []
        levels = range(9) if layer == TISSUE else range(1)
        for level in levels:
            v, u = np.mgrid[0:97, -180:181].astype("f")
            depth = v / 96 if layer == TISSUE else (v / 2 - 8) / 32
            coords = np.stack([u / 180, depth, np.full_like(u, level / 8)], -1)
            tex = model(features(torch.from_numpy(coords.reshape(-1, 3))))
            probes.append(tex.numpy().reshape(*u.shape, 4))
        return np.stack(probes), model.state_dict(), scores


def exposure() -> dict:
    """Fit a regularized kernel model for upper and lower visible crown depth."""
    _, top, up, lo, base, width, corner = np.asarray(CALIBRATION, dtype="f").T
    inputs = np.stack([(base - top) / 22, width / 53, (top - corner) / 16], -1)
    labels = np.stack([up - top, base - lo], -1)
    kernel = np.exp(-((inputs[:, None] - inputs[None, :]) ** 2).sum(2) / 2)
    coef = np.linalg.solve(kernel + 0.09 * np.eye(len(inputs)), labels)
    return {"poses": inputs, "exposure": coef.astype("f")}


def main() -> None:
    """Fit the three surface fields and cache an inference-only material bundle."""
    logging.basicConfig(level=logging.INFO, format="%(message)s")
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("sheet", type=Path, nargs="?", default=STORE / "sheet.png")
    parser.add_argument("--steps", type=int, default=1400)
    args = parser.parse_args()
    if args.steps < 1:
        parser.error("The number of steps must be positive.")
    if not args.sheet.is_file():
        parser.error(f"Missing reference sheet at {args.sheet}")
    start = time.monotonic()
    original = args.sheet.read_bytes()
    digest = hashlib.sha256(original).hexdigest()
    if digest != SHEET:
        parser.error("Use the original 1298 x 1212 PNG matching the tooth calibration.")
    sheet = cv2.imdecode(np.frombuffer(original, dtype=np.uint8), cv2.IMREAD_COLOR)
    STORE.mkdir(parents=True, exist_ok=True, mode=0o700)
    cached = STORE / "sheet.png"
    if not cached.exists():
        with cached.open("xb") as stream:
            stream.write(original)
    elif hashlib.sha256(cached.read_bytes()).hexdigest() != SHEET:
        parser.error(
            f"Unexpected cached reference at {cached}. Move it before refitting."
        )
    torch.set_num_threads(4)
    torch.manual_seed(1187)
    device = "mps" if torch.backends.mps.is_available() else "cpu"
    tables = exposure()
    networks = {}
    report = {
        "sha256": digest,
        "steps": args.steps,
        "device": device,
        "holdout_tiles": sorted(i + 1 for i in HOLDOUT),
    }
    for i, name in enumerate(("upper", "lower", "tissue")):
        tables[name], networks[name], report[name] = fit(sheet, i, device, args.steps)
        if not np.isfinite(tables[name]).all():
            msg = "Failed to train mouth surface"
            raise ArithmeticError(msg)
    report["elapsed_seconds"] = round(time.monotonic() - start, 2)
    torch.save(networks, STORE / "fields.pt")
    (STORE / "fit.json").write_text(json.dumps(report, indent=2))
    stage = STORE / "materials.tmp.npz"
    np.savez_compressed(stage, **tables)
    stage.replace(STORE / "materials.npz")
    log.info("Finished in %.2fs", report["elapsed_seconds"])


if __name__ == "__main__":
    main()
