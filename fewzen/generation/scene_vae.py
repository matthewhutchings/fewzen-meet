"""Encode and decode Wan 2.2 TI2V latents with a streaming, full-frame MLX VAE."""

import os
import sys
from pathlib import Path

os.environ.update(HF_HUB_OFFLINE="1", HF_HUB_DISABLE_TELEMETRY="1")
import mlx.core as mx
import numpy as np
from mlx.utils import tree_flatten
from mflux.models.wan.model.wan_vae import Wan2_2_VAE
from PIL import Image, ImageOps


def checkpoint_key(key):
    """Convert MLX layer names to those in the pinned original Wan checkpoint."""
    key = key.replace(".conv3d.", ".")
    for prefix, source in (
        ("post_quant_conv.", "conv2."),
        ("quant_conv.", "conv1."),
        ("encoder.conv_in.", "encoder.conv1."),
        ("encoder.norm_out.weight", "encoder.head.0.gamma"),
        ("encoder.conv_out.", "encoder.head.2."),
        ("decoder.conv_in.", "decoder.conv1."),
        ("decoder.norm_out.weight", "decoder.head.0.gamma"),
        ("decoder.conv_out.", "decoder.head.2."),
    ):
        if key.startswith(prefix):
            return source + key[len(prefix):]
    for dst, src in (
        ("mid_block.resnets.0.", "middle.0."),
        ("mid_block.resnets.1.", "middle.2."),
        ("mid_block.attentions.0.", "middle.1."),
        ("up_blocks.", "upsamples."),
        ("down_blocks.", "downsamples."),
        (".resnets.", ".downsamples." if key.startswith("encoder.") else ".upsamples."),
        (".downsampler.", ".downsamples.2."),
        (".upsampler.", ".upsamples.3."),
        ("resample_conv.", "resample.1."),
        ("conv_shortcut.", "shortcut."),
        (".norm.weight", ".norm.gamma"),
        ("norm1.weight", "residual.0.gamma"),
        ("norm2.weight", "residual.3.gamma"),
        (".conv1.", ".residual.2."),
        (".conv2.", ".residual.6."),
    ):
        key = key.replace(dst, src)
    return key


def load_vae():
    vae = Wan2_2_VAE()
    weights = mx.load(str(Path(sys.prefix).parent / "vae.safetensors"))
    layers = []
    for key, param in tree_flatten(vae.parameters()):
        name = checkpoint_key(key)
        value = weights[name]
        if name.endswith(".weight"):
            value = mx.moveaxis(value, 1, -1)
        if param.shape != value.shape:
            raise ValueError(f"Incorrect VAE weight shape for {key}")
        layers.append((key, value.astype(mx.float16)))
    vae.load_weights(layers, strict=True)
    return vae


def encode(folder, source, width, height):
    with Image.open(source) as image:
        frame = ImageOps.fit(ImageOps.exif_transpose(image).convert("RGB"), (int(width), int(height)),
                             method=Image.Resampling.LANCZOS)
    rgb = mx.array(np.asarray(frame), dtype=mx.float16) / 127.5 - 1
    latent = load_vae().encode(rgb.transpose(2, 0, 1)[None, :, None, :, :])
    mx.save(str(folder / "start.npy"), latent.astype(mx.float32))


def decode(folder):
    vae = load_vae()
    latents = mx.load(str(folder / "motion.npy")).astype(mx.float16)
    total = (latents.shape[2] - 1) * 4 + 1
    count = 0
    # FastWan can increase contrast as it leaves the conditioned frame.
    # Estimate one bounded adjustment over the first quarter second and
    # then hold it fixed so later camera and lighting changes remain intact.
    conditioned = (folder / "start.npy").is_file()
    for batch in vae.iter_decode_slices(latents):
        for frame in np.asarray(batch[0].transpose(1, 2, 3, 0)):
            if not np.isfinite(frame).all():
                raise ValueError("Invalid frame returned by Wan")
            pixels = (frame.astype(np.float32) + 1) * 127.5
            if conditioned:
                if count <= 4:
                    y = pixels[::4, ::4] @ np.array([0.299, 0.587, 0.114], dtype=np.float32)
                    if count == 0:
                        mean, spread = y.mean(), y.std()
                    gain = np.clip(spread / max(y.std(), 1), 0.85, 1.0)
                    shift = np.clip(mean - y.mean(), -10, 10)
                pixels = (pixels - mean) * gain + mean + shift
            image = Image.fromarray(np.clip(pixels, 0, 255).astype(np.uint8))
            image.save(folder / f"frame_{count:04d}.png", compress_level=1)
            count += 1
        print(f"Decoded {count}/{total}", flush=True)
    if count != total:
        raise ValueError("Incomplete Wan decode")


if __name__ == "__main__":
    mx.set_cache_limit(2**30)
    output = Path(sys.argv[2])
    if sys.argv[1] == "encode":
        encode(output, *sys.argv[3:])
    else:
        decode(output)
