"""Render a photograph locally from saved portraits or one Studio reference."""

import json
import os
import sys
from pathlib import Path
from tempfile import TemporaryDirectory

os.environ.update(
    HF_HUB_OFFLINE="1", HF_HUB_DISABLE_TELEMETRY="1", TRANSFORMERS_OFFLINE="1"
)

import mlx.core as mx
from mflux.models.flux2.variants import Flux2KleinEdit
from PIL import Image, ImageOps, ImageStat

ROOT = Path(__file__).resolve().parents[2]
MODEL = ROOT / ".fewzen-avatar/images/klein-4b-q8"
REFERENCES = [
    ("Centered neutral studio portrait-4.png", 512),
    ("Realistic three-quarter studio headshot-5.png", 384),
]


def render(folder):
    job = json.loads((folder / "job.json").read_text())
    first_frame = job.get("sceneVideo", {}).get("subject") == "matthew"
    if job.get("worker") != "local" or (job.get("mode") != "image" and not first_frame):
        raise ValueError("Expected a local image job")
    if not (MODEL / ".ready").is_file():
        raise RuntimeError("Run bash fewzen/generation/setup-images.sh first")
    spec = job["sceneVideo"] if first_frame else job["image"]
    size = tuple(job["stillSize"]) if first_frame else (spec["width"], spec["height"])
    reference = job.get("referenceFile")
    prompt = (
        "Use the supplied photograph as the visual reference. Preserve the identity "
        "and proportions of its subject. " + job["prompt"]
        if reference else
        "Create a single realistic editorial photograph of the same man shown in both "
        "reference photos. Preserve his exact identity, natural facial proportions, "
        "eyes, nose, jawline, hairline and skin texture. "
        + ("Show the opening instant of this scene. " if first_frame else "")
        + job["prompt"]
        + " Natural light on real skin, lifelike expression, sharp eyes. One photograph, "
        "no collage, no lettering, no watermark."
    )
    # Keep conditioning tokens bounded even with full-resolution source portraits.
    with TemporaryDirectory(dir=folder, prefix=".portrait-") as temp:
        refs = []
        sources = ([(folder.parents[1] / reference, 896)] if reference else
                   [(ROOT / "morematthew" / name, width) for name, width in REFERENCES])
        for source_path, width in sources:
            path = Path(temp) / f"ref{len(refs)}.png"
            with Image.open(source_path) as original:
                source = ImageOps.exif_transpose(original)
                source.thumbnail((width, width * 5 // 4), Image.Resampling.LANCZOS)
                source.convert("RGB").save(path)
            refs.append(path)
        mx.set_cache_limit(2 * 1024**3)
        model = Flux2KleinEdit(model_path=str(MODEL), compute_precision=mx.float16)
        print("Rendering portrait", flush=True)
        result = model.generate_image(
            seed=spec["seed"],
            prompt=prompt,
            image_paths=refs,
            width=size[0],
            height=size[1],
            num_inference_steps=4,
        )
        image = result.image.convert("RGB")
        if image.size != size or max(ImageStat.Stat(image).stddev) < 2:
            raise RuntimeError("Model returned a blank or incorrectly sized image")
        image.info.clear()
        image.save(Path(temp) / "portrait.png")
        image.thumbnail((480, 480), Image.Resampling.LANCZOS)
        image.save(Path(temp) / "preview.jpg", quality=90)
        for name in ("portrait.png", "preview.jpg"):
            (Path(temp) / name).replace(folder / name)


if __name__ == "__main__":
    render(Path(sys.argv[1]))
