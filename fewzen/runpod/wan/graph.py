"""Build a private ComfyUI API graph for a spoken take, including motion continuation."""

import argparse
import json
import re
from pathlib import Path

NEGATIVE = (
    "motion blur, unfocused eyes, animation, cartoon, doll, wax, airbrushed skin, "
    "plastic skin, artificial smile, stiff posture, frozen, bad teeth, enlarged teeth, "
    "asymmetrical eyes, deformed fingers, extra fingers, missing fingers, disjointed arms, "
    "floating objects, camera shake, panning, zoom, subtitles, text, watermark"
)


def graph(image, audio, name, prompts, seed, steps, width, height, length):
    """Each successive direction uses the previous video latents and the same audio clock."""
    if not all(
        isinstance(v, str) and re.fullmatch(r"[A-Za-z0-9_-]+", v)
        for v in (image, audio, name)
    ):
        raise ValueError("Use simple input and take names without extensions")
    if not (
        isinstance(prompts, list)
        and 1 <= len(prompts) <= 3
        and all(isinstance(p, str) and p.strip() for p in prompts)
    ):
        raise ValueError("Provide one to three shot directions")
    if any(
        type(v) is not int for v in (seed, width, height, length, steps)
    ) or not 0 <= seed <= 2**64 - len(prompts):
        raise ValueError("Use integer settings and a valid seed for each block")
    if (
        width % 16
        or height % 16
        or not (256 <= width <= 1280 and 256 <= height <= 1024)
    ):
        raise ValueError("Use dimensions divisible by 16")
    if length % 4 != 1 or not 17 <= length <= 105 or not 4 <= steps <= 8:
        raise ValueError("Use 4n+1 frames per block and 4 to 8 sampling steps")
    nodes = {}

    def add(kind, **inputs):
        key = str(len(nodes) + 1)
        nodes[key] = {"class_type": kind, "inputs": inputs}
        return [key, 0]

    ref = add("LoadImage", image=image + ".jpg")
    voice = add("LoadAudio", audio=audio + ".wav")
    clip = add(
        "CLIPLoader",
        clip_name="umt5_xxl_fp8_e4m3fn_scaled.safetensors",
        type="wan",
        device="default",
    )
    positive = [add("CLIPTextEncode", clip=clip, text=p) for p in prompts]
    negative = add("CLIPTextEncode", clip=clip, text=NEGATIVE)
    vae = add("VAELoader", vae_name="wan_2.1_vae.safetensors")
    encoder = add(
        "AudioEncoderLoader",
        audio_encoder_name="wav2vec2_large_english_fp16.safetensors",
    )
    speech = add("AudioEncoderEncode", audio_encoder=encoder, audio=voice)
    model = add(
        "UNETLoader",
        unet_name="wan2.2_s2v_14B_fp8_scaled.safetensors",
        weight_dtype="default",
    )
    lora = add(
        "LoraLoaderModelOnly",
        model=model,
        lora_name="wan2.2_t2v_lightx2v_4steps_lora_v1.1_high_noise.safetensors",
        strength_model=1.0,
    )
    sampling = add("ModelSamplingSD3", model=lora, shift=8)
    video = None
    for index, pos in enumerate(positive):
        conditioning = dict(
            positive=pos,
            negative=negative,
            vae=vae,
            length=length,
            audio_encoder_output=speech,
            ref_image=ref,
        )
        if video is None:
            cond = add(
                "WanSoundImageToVideo",
                width=width,
                height=height,
                batch_size=1,
                **conditioning,
            )
        else:
            cond = add("WanSoundImageToVideoExtend", video_latent=video, **conditioning)
        sample = add(
            "KSampler",
            model=sampling,
            seed=seed + index,
            steps=steps,
            cfg=1.0,
            sampler_name="uni_pc",
            scheduler="simple",
            positive=cond,
            negative=[cond[0], 1],
            latent_image=[cond[0], 2],
            denoise=1.0,
        )
        video = (
            sample
            if video is None
            else add("LatentConcat", samples1=video, samples2=sample, dim="t")
        )
    # Prepend a latent to prime the causal decoder, then drop its warmup.
    head = add("LatentCut", samples=video, dim="t", index=0, amount=1)
    joined = add("LatentConcat", samples1=head, samples2=video, dim="t")
    decoded = add("VAEDecode", samples=joined, vae=vae)
    frames = add(
        "ImageFromBatch",
        image=decoded,
        batch_index=3,
        length=(length + 3) * len(prompts) - 3,
    )
    add("SaveImage", images=frames, filename_prefix=name + "/frame")
    return nodes


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("recipe", type=Path)
    args = parser.parse_args()
    print(json.dumps(graph(**json.loads(args.recipe.read_text())), indent=2))
