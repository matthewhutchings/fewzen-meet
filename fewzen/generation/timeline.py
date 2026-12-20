"""Render a validated production timeline into a branded master and section files."""

from __future__ import annotations

import colorsys
import json
import math
import os
import shutil
import subprocess
import sys
import zipfile
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont


W, H, FPS = 1920, 1080, 30
JOB = Path(sys.argv[1]).resolve()
GEN = JOB.parent.parent
JOBS = GEN / "jobs"
ASSETS = GEN / "assets"
WORK = JOB / ".timeline"
CACHE = GEN / "section-cache"
RENDERER = "production-v3"

FONT_REGULAR = "/System/Library/Fonts/Supplemental/Arial.ttf"
FONT_BOLD = "/System/Library/Fonts/Supplemental/Arial Bold.ttf"


def progress(value, stage, segment=None):
    message = {"stage": stage, "progress": max(0, min(100, int(value)))}
    if segment is not None:
        message["segment"] = segment
    print("@@PROGRESS " + json.dumps(message), flush=True)


def run(args):
    result = subprocess.run(
        [str(item) for item in args],
        stdin=subprocess.DEVNULL,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    )
    if result.returncode:
        tail = "\n".join(result.stderr.strip().splitlines()[-14:])
        raise RuntimeError(f"ffmpeg failed ({result.returncode}): {tail}")
    return result.stdout


def probe(path):
    data = json.loads(
        run(
            [
                "ffprobe",
                "-v",
                "error",
                "-show_streams",
                "-show_format",
                "-of",
                "json",
                path,
            ]
        )
    )
    video = next((s for s in data.get("streams", []) if s.get("codec_type") == "video"), None)
    audio = any(s.get("codec_type") == "audio" for s in data.get("streams", []))
    return {
        "duration": float(data.get("format", {}).get("duration", 0)),
        "width": video.get("width") if video else None,
        "height": video.get("height") if video else None,
        "hasVideo": video is not None,
        "hasAudio": audio,
    }


def rgb(value):
    value = value.lstrip("#")
    return tuple(int(value[i : i + 2], 16) for i in (0, 2, 4))


def mix(a, b, amount):
    return tuple(round(x * (1 - amount) + y * amount) for x, y in zip(a, b))


def font(size, bold=False):
    path = FONT_BOLD if bold else FONT_REGULAR
    try:
        return ImageFont.truetype(path, size=size)
    except OSError:
        try:
            return ImageFont.truetype("DejaVuSans.ttf", size=size)
        except OSError:
            return ImageFont.load_default(size=size)


def wrap(draw, value, face, width):
    words = str(value).split()
    if not words:
        return [""]
    lines, line = [], ""
    for word in words:
        trial = f"{line} {word}".strip()
        if line and draw.textlength(trial, font=face) > width:
            lines.append(line)
            line = word
        else:
            line = trial
    if line:
        lines.append(line)
    return lines


def draw_lines(draw, lines, face, x, y, fill, line_height, anchor="la"):
    for i, line in enumerate(lines):
        kwargs = {} if anchor == "la" else {"anchor": anchor}
        draw.text((x, y + i * line_height), line, font=face, fill=fill, **kwargs)
    return y + len(lines) * line_height


def backdrop(background, accent, variant="title"):
    start = rgb(background)
    dark = mix(start, (2, 7, 15), 0.45)
    bright = mix(start, (42, 67, 92), 0.38)
    pixels = []
    for y in range(H):
        ratio = y / max(1, H - 1)
        color = mix(dark, bright, ratio**1.25)
        pixels.extend([color] * W)
    image = Image.fromarray(__import__("numpy").array(pixels, dtype="uint8").reshape(H, W, 3), "RGB")
    layer = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    draw = ImageDraw.Draw(layer)
    accent_rgb = rgb(accent)
    if variant == "title":
        draw.ellipse((W - 510, -280, W + 280, 510), outline=(*accent_rgb, 58), width=2)
        draw.ellipse((W - 390, -160, W + 160, 390), outline=(*accent_rgb, 96), width=2)
        draw.rounded_rectangle((132, 172, 210, 180), radius=4, fill=(*accent_rgb, 255))
    else:
        draw.rounded_rectangle((132, 106, 192, 114), radius=4, fill=(*accent_rgb, 255))
    return Image.alpha_composite(image.convert("RGBA"), layer).convert("RGB")


def paste_logo(image, asset_file, box, opacity=1.0, position=(0, 0)):
    path = ASSETS / asset_file
    if not path.exists():
        return
    with Image.open(path) as source:
        logo = source.convert("RGBA")
    max_w, max_h = box
    ratio = min(max_w / logo.width, max_h / logo.height, 1)
    logo = logo.resize((max(1, round(logo.width * ratio)), max(1, round(logo.height * ratio))), Image.LANCZOS)
    if opacity < 1:
        logo.putalpha(logo.getchannel("A").point(lambda v: round(v * opacity)))
    if image.mode == "RGBA":
        image.alpha_composite(logo, position)
    else:
        image.paste(logo, position, logo)


def render_title(draw, image, visual):
    fg = (*rgb(visual["textColor"]), 255)
    accent = (*rgb(visual["accent"]), 255)
    if visual.get("logo"):
        paste_logo(image, visual["logo"]["assetFile"], (230, 105), 1, (132, 140))
        top = 380
    else:
        top = 280
    headline_face = font(94 if len(visual["headline"]) < 42 else 76, True)
    lines = wrap(draw, visual["headline"], headline_face, 1580)
    y = draw_lines(draw, lines, headline_face, 132, top, fg, 108)
    draw.rounded_rectangle((132, y + 32, 236, y + 40), radius=4, fill=accent)
    if visual.get("subheadline"):
        sub_face = font(38)
        sub = wrap(draw, visual["subheadline"], sub_face, 1480)
        draw_lines(draw, sub, sub_face, 132, y + 74, (255, 255, 255, 205), 52)
    if visual["template"] == "end-card":
        draw.text((W - 132, H - 108), "Fewzen", font=font(30, True), fill=(*rgb(visual["accent"]), 220), anchor="ra")


def render_graphic(draw, image, visual):
    fg = (*rgb(visual["textColor"]), 255)
    accent = (*rgb(visual["accent"]), 255)
    dim = (255, 255, 255, 170)
    if visual.get("title"):
        draw_lines(draw, wrap(draw, visual["title"], font(58, True), 1640), font(58, True), 132, 120, fg, 68)
    if visual.get("subtitle"):
        draw_lines(draw, wrap(draw, visual["subtitle"], font(32), 1640), font(32), 132, 202, dim, 42)
    template = visual["template"]
    if template == "stat":
        value_face = font(184, True)
        draw.text((W // 2, 515), visual["value"], font=value_face, fill=accent, anchor="mm")
        label_face = font(44)
        draw_lines(
            draw,
            wrap(draw, visual["label"], label_face, 1500),
            label_face,
            W // 2,
            700,
            fg,
            56,
            anchor="ma",
        )
        return
    if template == "bars":
        items = visual["items"]
        highest = max(item["value"] for item in items) or 1
        y = 278
        step = min(112, 640 // len(items))
        for item in items:
            draw.text((132, y), item["label"], font=font(32, True), fill=fg, anchor="la")
            left, width, height = 570, 1000, 28
            draw.rounded_rectangle((left, y - 2, left + width, y + height - 2), radius=12, fill=(255, 255, 255, 28))
            used = max(12, round(width * item["value"] / highest))
            draw.rounded_rectangle((left, y - 2, left + used, y + height - 2), radius=12, fill=accent)
            draw.text((left + width + 24, y), item["display"], font=font(30, True), fill=accent, anchor="la")
            y += step
        return
    items = visual["items"]
    columns = len(items) if len(items) <= 4 else 2
    rows = math.ceil(len(items) / columns)
    gap = 28
    left, top = 132, 260
    card_w = (W - left * 2 - gap * (columns - 1)) // columns
    card_h = min(510, (H - top - 110 - gap * (rows - 1)) // rows)
    for index, item in enumerate(items):
        col, row = index % columns, index // columns
        x = left + col * (card_w + gap)
        y = top + row * (card_h + gap)
        draw.rounded_rectangle((x, y, x + card_w, y + card_h), radius=24, fill=(255, 255, 255, 18), outline=(255, 255, 255, 34), width=2)
        draw.rounded_rectangle((x + 32, y + 34, x + 96, y + 40), radius=3, fill=accent)
        title_face = font(38, True)
        ti = draw_lines(draw, wrap(draw, item["title"], title_face, card_w - 64), title_face, x + 32, y + 72, fg, 46)
        body_face = font(28)
        draw_lines(draw, wrap(draw, item["text"], body_face, card_w - 64), body_face, x + 32, ti + 20, dim, 39)


def place(box_w, box_h, position):
    left, center, right = 96, (W - box_w) // 2, W - box_w - 96
    top, middle, bottom = 80, (H - box_h) // 2, H - box_h - 96
    return {
        "top-left": (left, top),
        "top-center": (center, top),
        "top-right": (right, top),
        "middle-left": (left, middle),
        "center": (center, middle),
        "middle-right": (right, middle),
        "bottom-left": (left, bottom),
        "bottom-center": (center, bottom),
        "bottom-right": (right, bottom),
    }[position]


def render_overlay(item, index):
    layer = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    draw = ImageDraw.Draw(layer)
    if item["type"] == "image":
        path = ASSETS / item["assetFile"]
        with Image.open(path) as source:
            logo = source.convert("RGBA")
        logo = logo.resize((item["width"], max(1, round(logo.height * item["width"] / logo.width))), Image.LANCZOS)
        x, y = place(logo.width, logo.height, item["position"])
        paste_logo(layer, item["assetFile"], (logo.width, logo.height), item["opacity"], (x, y))
    elif item["type"] == "lower-third":
        box_w, box_h = 920, 196 if item.get("subtitle") else 142
        x, y = place(box_w, box_h, item["position"])
        draw.rounded_rectangle((x, y, x + box_w, y + box_h), radius=22, fill=(11, 20, 35, 224), outline=(255, 255, 255, 38), width=2)
        accent = (*rgb(item["accent"]), 255)
        draw.rounded_rectangle((x + 22, y + 28, x + 30, y + box_h - 28), radius=4, fill=accent)
        draw.text((x + 58, y + 30), item["title"], font=font(42, True), fill=(255, 255, 255, 255))
        if item.get("subtitle"):
            draw.text((x + 58, y + 94), item["subtitle"], font=font(30), fill=(220, 232, 240, 235))
            draw.rounded_rectangle((x + 58, y + 140, x + 150, y + 143), radius=1, fill=accent)
    elif item["type"] == "text":
        face = font(item["size"], True)
        lines = wrap(draw, item["text"], face, 1580)
        widths = [draw.textlength(line, font=face) for line in lines]
        box_w = min(W - 80, max(widths) + 74)
        box_h = len(lines) * round(item["size"] * 1.24) + 48
        x, y = place(round(box_w), box_h, item["position"])
        if item.get("background"):
            draw.rounded_rectangle((x, y, x + box_w, y + box_h), radius=20, fill=(*rgb(item["background"]), 220))
        draw_lines(draw, lines, face, x + box_w / 2, y + 24, (*rgb(item["color"]), 255), round(item["size"] * 1.24), anchor="ma")
    else:
        title_face, body_face = font(38, True), font(30)
        title_lines = wrap(draw, item.get("title", "Callout"), title_face, 500)
        body_lines = wrap(draw, item["text"], body_face, 500)
        box_w = 580
        box_h = 72 + len(title_lines) * 46 + len(body_lines) * 40
        x, y = place(box_w, box_h, item["position"])
        draw.rounded_rectangle((x, y, x + box_w, y + box_h), radius=22, fill=(11, 20, 35, 238), outline=(255, 255, 255, 48), width=2)
        accent = (*rgb(item["accent"]), 255)
        draw.rounded_rectangle((x + 28, y + 26, x + 90, y + 32), radius=3, fill=accent)
        end = draw_lines(draw, title_lines, title_face, x + 28, y + 50, (255, 255, 255, 255), 46)
        draw_lines(draw, body_lines, body_face, x + 28, end + 8, (218, 231, 241, 240), 40)
    path = WORK / f"overlay-{index}.png"
    layer.save(path)
    return path


def image_fit(source, destination, target_w, target_h, mode, zoom, focus):
    with Image.open(source) as original:
        image = original.convert("RGB")
    scale_w, scale_h = target_w * zoom, target_h * zoom
    if mode == "cover":
        ratio = max(scale_w / image.width, scale_h / image.height)
    else:
        ratio = min(scale_w / image.width, scale_h / image.height)
    resized = image.resize((max(1, round(image.width * ratio)), max(1, round(image.height * ratio))), Image.LANCZOS)
    canvas = Image.new("RGB", (round(scale_w), round(scale_h)), (9, 16, 28))
    canvas.paste(resized, ((canvas.width - resized.width) // 2, (canvas.height - resized.height) // 2))
    x = round((canvas.width - target_w) * focus["x"])
    y = round((canvas.height - target_h) * focus["y"])
    canvas.crop((x, y, x + target_w, y + target_h)).save(destination)


def video_filter(mode, zoom, focus):
    if mode == "cover":
        return (
            f"scale={round(W * zoom)}:{round(H * zoom)}:force_original_aspect_ratio=increase,"
            f"crop={W}:{H}:(in_w-{W})*{focus['x']}:(in_h-{H})*{focus['y']}"
        )
    return (
        f"scale={round(W * zoom)}:{round(H * zoom)}:force_original_aspect_ratio=decrease,"
        f"pad={round(W * zoom)}:{round(H * zoom)}:(ow-iw)/2:(oh-ih)/2:color=0x09101C,"
        f"crop={W}:{H}:(in_w-{W})*{focus['x']}:(in_h-{H})*{focus['y']}"
    )


def encode_still(png, destination, duration, motion=False):
    visual = f"scale={W}:{H},setsar=1,fps={FPS}"
    if motion:
        step = 0.016 / max(0.1, duration * FPS)
        fade = min(0.32, duration * 0.35)
        visual += (
            f",zoompan=z='min(zoom+{step:.7f},1.016)':x='iw/2-(iw/zoom/2)':"
            f"y='ih/2-(ih/zoom/2)':d=1:s={W}x{H}:fps={FPS}"
            f",fade=t=in:st=0:d={fade:.3f}"
        )
    visual += ",format=yuv420p"
    run(
        [
            "ffmpeg",
            "-y",
            "-loglevel",
            "error",
            "-loop",
            "1",
            "-framerate",
            FPS,
            "-i",
            png,
            "-f",
            "lavfi",
            "-i",
            "anullsrc=r=48000:cl=stereo",
            "-t",
            f"{duration:.3f}",
            "-vf",
            visual,
            "-c:v",
            "libx264",
            "-preset",
            "veryfast",
            "-crf",
            "16",
            "-r",
            str(FPS),
            "-c:a",
            "aac",
            "-b:a",
            "192k",
            "-ar",
            "48000",
            "-ac",
            "2",
            "-shortest",
            "-movflags",
            "+faststart",
            destination,
        ]
    )


def apply_overlays(base, overlays, destination, duration):
    if not overlays:
        shutil.copy2(base, destination)
        return
    args = ["ffmpeg", "-y", "-loglevel", "error", "-i", base]
    filters = [f"[0:v]fps={FPS},setsar=1[v0]"]
    current = "v0"
    for index, item in enumerate(overlays):
        start = min(item.get("at", 0), max(0, duration - 0.1))
        end = min(duration, start + item["duration"]) if item.get("duration") else duration
        if end - start < 0.05:
            continue
        image = render_overlay(item, index)
        args += ["-loop", "1", "-framerate", str(FPS), "-i", image]
        fade = min(item.get("fade", 0.2), (end - start) / 2)
        chain = f"[{index + 1}:v]fps={FPS},format=rgba"
        if fade > 0:
            chain += f",fade=t=in:st={start:.3f}:d={fade:.3f}:alpha=1,fade=t=out:st={end - fade:.3f}:d={fade:.3f}:alpha=1"
        chain += f"[o{index}]"
        filters.append(chain)
        filters.append(
            f"[{current}][o{index}]overlay=0:0:enable='between(t,{start:.3f},{end:.3f})':eof_action=repeat[{ 'v' + str(index + 1)}]"
        )
        current = f"v{index + 1}"
    args += [
        "-filter_complex",
        ";".join(filters),
        "-map",
        f"[{current}]",
        "-map",
        "0:a",
        "-t",
        f"{duration:.3f}",
        "-c:a",
        "copy",
        "-c:v",
        "libx264",
        "-preset",
        "veryfast",
        "-crf",
        "16",
        "-pix_fmt",
        "yuv420p",
        "-r",
        str(FPS),
        destination,
    ]
    run(args)


def source_clip(section):
    folder = JOBS / section["jobId"]
    result = json.loads((folder / "result.json").read_text())
    name = result["files"].get("video") or result["files"].get("presenter")
    if not name:
        raise RuntimeError(f"Avatar section {section['id']} has no rendered clip")
    source = folder / name
    if not source.exists():
        raise RuntimeError(f"Avatar section {section['id']} clip is missing")
    return source, folder / "timing.json"


def render_section(section, target):
    kind = section["type"]
    length = section.get("duration")
    if kind == "avatar":
        source, timing = source_clip(section)
        info = probe(source)
        if not info["hasVideo"] or not info["hasAudio"]:
            raise RuntimeError(f"Avatar section {section['id']} has incomplete video or audio")
        length = info["duration"]
        base = WORK / f"base-{section['id']}.mp4"
        run(
            [
                "ffmpeg",
                "-y",
                "-loglevel",
                "error",
                "-i",
                source,
                "-vf",
                f"scale={W}:{H}:force_original_aspect_ratio=decrease,pad={W}:{H}:(ow-iw)/2:(oh-ih)/2:color=0x09101C,setsar=1,fps={FPS}",
                "-af",
                "aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo",
                "-c:v",
                "libx264",
                "-preset",
                "veryfast",
                "-crf",
                "16",
                "-pix_fmt",
                "yuv420p",
                "-c:a",
                "aac",
                "-b:a",
                "192k",
                "-movflags",
                "+faststart",
                base,
            ]
        )
    elif kind in ("title", "graphic", "spacer"):
        length = float(length)
        visual = section["visual"]
        if kind == "spacer":
            image = Image.new("RGBA", (W, H), (*rgb(visual["color"]), 255))
        else:
            accent = visual.get("accent", "#52D3C2")
            image = backdrop(visual.get("background", "#0B1626"), accent, "title" if kind == "title" else "graphic")
        if image.mode != "RGB":
            image = image.convert("RGB")
        draw = ImageDraw.Draw(image, "RGBA")
        if kind == "title":
            render_title(draw, image, visual)
        elif kind == "graphic":
            render_graphic(draw, image, visual)
        png = WORK / f"card-{section['id']}.png"
        image.convert("RGB").save(png)
        base = WORK / f"base-{section['id']}.mp4"
        encode_still(png, base, length, kind == "title")
    else:
        visual = section["visual"]
        asset = ASSETS / visual["assetFile"]
        length = float(length)
        base = WORK / f"base-{section['id']}.mp4"
        if visual["assetKind"] == "image":
            fitted = WORK / f"media-{section['id']}.png"
            image_fit(asset, fitted, W, H, visual["fit"], visual["zoom"], visual["focus"])
            encode_still(fitted, base, length)
        else:
            info = probe(asset)
            vf = video_filter(visual["fit"], visual["zoom"], visual["focus"])
            start = float(visual.get("trimStart", 0))
            audio = info["hasAudio"] and not visual.get("muted")
            args = ["ffmpeg", "-y", "-loglevel", "error", "-ss", f"{start:.3f}", "-i", asset]
            if audio:
                args += [
                    "-filter_complex",
                    f"[0:v]{vf},fps={FPS},setsar=1,format=yuv420p[v];[0:a]volume={visual.get('volume', 1):.4f},aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo[a]",
                    "-map",
                    "[v]",
                    "-map",
                    "[a]",
                ]
            else:
                args += ["-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo"]
                args += [
                    "-filter_complex",
                    f"[0:v]{vf},fps={FPS},setsar=1,format=yuv420p[v]",
                    "-map",
                    "[v]",
                    "-map",
                    "1:a",
                ]
            args += [
                "-t",
                f"{length:.3f}",
                "-c:v",
                "libx264",
                "-preset",
                "veryfast",
                "-crf",
                "16",
                "-c:a",
                "aac",
                "-b:a",
                "192k",
                "-ar",
                "48000",
                "-ac",
                "2",
                "-movflags",
                "+faststart",
                base,
            ]
            run(args)
    # A short source can be frozen for its requested media duration. The
    # normalized clip is always exactly the timeline length.
    info = probe(base)
    if info["duration"] < length - 0.08:
        extended = WORK / f"extended-{section['id']}.mp4"
        run(
            [
                "ffmpeg",
                "-y",
                "-loglevel",
                "error",
                "-i",
                base,
                "-vf",
                f"tpad=stop_mode=clone:stop_duration={max(0.1, length - info['duration']):.3f}",
                "-af",
                f"apad=pad_dur={max(0.1, length - info['duration']):.3f}",
                "-t",
                f"{length:.3f}",
                "-c:v",
                "libx264",
                "-preset",
                "veryfast",
                "-crf",
                "16",
                "-pix_fmt",
                "yuv420p",
                "-c:a",
                "aac",
                "-b:a",
                "192k",
                "-movflags",
                "+faststart",
                extended,
            ]
        )
        base = extended
    apply_overlays(base, section.get("overlays", []), target, length)
    actual = probe(target)
    if actual["duration"] + 0.08 < length:
        raise RuntimeError(f"Section {section['id']} is shorter than requested")
    return length


def combine(segments, durations, target):
    if len(segments) == 1:
        shutil.copy2(segments[0]["path"], target)
        return durations[0], [0.0]
    args = ["ffmpeg", "-y", "-loglevel", "error"]
    for segment in segments:
        args += ["-i", segment["path"]]
    # concat returns a microsecond time base, while MP4 tracks use their own
    # clocks. Give xfade matching frame clocks even immediately after a cut.
    filters = [f"[{i}:v]settb=1/{FPS}[src{i}]" for i in range(len(segments))]
    vprev, aprev, total = "src0", "0:a", durations[0]
    starts = [0.0]
    for index in range(1, len(segments)):
        transition = segments[index].get("transition") or {"type": "cut", "duration": 0}
        kind, overlap = transition["type"], float(transition.get("duration", 0))
        if kind == "cut":
            filters.append(
                f"[{vprev}][{aprev}][src{index}][{index}:a]concat=n=2:v=1:a=1[cut{index}][a{index}]"
            )
            filters.append(f"[cut{index}]fps={FPS}[v{index}]")
            starts.append(total)
            total += durations[index]
        else:
            if overlap >= min(total, durations[index]) - 0.02:
                raise RuntimeError("A transition is longer than the adjoining sections")
            offset = total - overlap
            filters.append(
                f"[{vprev}][src{index}]xfade=transition={kind}:duration={overlap:.3f}:offset={offset:.3f}[v{index}]"
            )
            filters.append(f"[{aprev}][{index}:a]acrossfade=d={overlap:.3f}:c1=tri:c2=tri[a{index}]")
            starts.append(offset)
            total += durations[index] - overlap
        vprev, aprev = f"v{index}", f"a{index}"
    args += [
        "-filter_complex",
        ";".join(filters),
        "-map",
        f"[{vprev}]",
        "-map",
        f"[{aprev}]",
        "-c:v",
        "libx264",
        "-preset",
        "fast",
        "-crf",
        "18",
        "-pix_fmt",
        "yuv420p",
        "-r",
        str(FPS),
        "-c:a",
        "aac",
        "-b:a",
        "192k",
        "-ar",
        "48000",
        "-ac",
        "2",
        "-movflags",
        "+faststart",
        target,
    ]
    run(args)
    return total, starts


def mix_audio(picture, audio, target, total):
    music, effects = audio.get("music"), audio.get("effects", [])
    if not music and not effects:
        shutil.copy2(picture, target)
        return
    args = ["ffmpeg", "-y", "-loglevel", "error", "-i", picture]
    filters = [
        "[0:a]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo[voice]"
    ]
    current = "voice"
    index = 1
    if music:
        if music.get("loop", True):
            args += ["-stream_loop", "-1"]
        args += ["-i", ASSETS / music["assetFile"]]
        chain = (
            f"[{index}:a]atrim=duration={total:.3f},asetpts=PTS-STARTPTS,"
            f"volume={music.get('gain', -22)}dB,aresample=48000,"
            "aformat=sample_fmts=fltp:channel_layouts=stereo"
        )
        if music.get("fadeIn", 0) > 0:
            chain += f",afade=t=in:st=0:d={music['fadeIn']:.3f}"
        if music.get("fadeOut", 0) > 0:
            chain += f",afade=t=out:st={max(0, total - music['fadeOut']):.3f}:d={music['fadeOut']:.3f}"
        chain += "[music]"
        filters.append(chain)
        if music.get("duck", True):
            filters.append(f"[{current}]asplit=2[voiceMix][side]")
            filters.append(
                "[music][side]sidechaincompress=threshold=0.035:ratio=5:attack=20:release=350:knee=2[ducked]"
            )
            filters.append("[voiceMix][ducked]amix=inputs=2:duration=first:normalize=0[mix]")
        else:
            filters.append(f"[{current}][music]amix=inputs=2:duration=first:normalize=0[mix]")
        current, index = "mix", index + 1
    for number, effect in enumerate(effects):
        at = min(float(effect["at"]), max(0, total - 0.05))
        args += ["-i", ASSETS / effect["assetFile"]]
        delay = round(at * 1000)
        filters.append(
            f"[{index}:a]atrim=duration={max(0.05, total - at):.3f},asetpts=PTS-STARTPTS,"
            f"volume={effect.get('gain', -8)}dB,adelay={delay}|{delay},"
            "aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo[fx]"
        )
        filters.append(f"[{current}][fx]amix=inputs=2:duration=first:normalize=0[mix{number}]")
        current, index = f"mix{number}", index + 1
    args += [
        "-filter_complex",
        ";".join(filters),
        "-map",
        "0:v:0",
        "-map",
        f"[{current}]",
        "-c:v",
        "copy",
        "-c:a",
        "aac",
        "-b:a",
        "192k",
        "-t",
        f"{total:.3f}",
        "-movflags",
        "+faststart",
        target,
    ]
    run(args)


def stamp(seconds, comma=True):
    millis = max(0, round(seconds * 1000))
    hours, millis = divmod(millis, 3600000)
    minutes, millis = divmod(millis, 60000)
    secs, millis = divmod(millis, 1000)
    return f"{hours:02}:{minutes:02}:{secs:02}{',' if comma else '.'}{millis:03}"


def captions(sections, starts, total):
    cues = []
    for section, start in zip(sections, starts):
        if section["type"] != "avatar":
            continue
        _, timing_path = source_clip(section)
        timing = json.loads(timing_path.read_text())
        for item in timing:
            begin, end = start + float(item["reply"]), start + float(item["end"])
            if end <= total + 0.05 and item.get("line"):
                cues.append((max(0, begin), min(total, end), item["line"]))
    srt = []
    for i, (begin, end, line) in enumerate(cues, 1):
        srt.append(f"{i}\n{stamp(begin)} --> {stamp(end)}\n{line}\n")
    (JOB / "captions.srt").write_text("\n".join(srt))
    vtt = ["WEBVTT\n"]
    for i, (begin, end, line) in enumerate(cues, 1):
        vtt.append(f"{i}\n{stamp(begin, False)} --> {stamp(end, False)}\n{line}\n")
    (JOB / "captions.vtt").write_text("\n".join(vtt))
    return len(cues)


def main():
    job = json.loads((JOB / "job.json").read_text())
    manifest = job["manifest"]
    sections = manifest["sections"]
    WORK.mkdir(parents=True, exist_ok=True)
    CACHE.mkdir(parents=True, exist_ok=True)
    normalized, durations, state = [], [], []
    total_items = len(sections)
    for index, section in enumerate(sections):
        lower = 5 + round(62 * index / total_items)
        key = section["fingerprint"]
        cached = CACHE / f"{key}.mp4"
        target = WORK / f"section-{index}-{section['id']}.mp4"
        progress(lower, "Section " + section["id"], {"id": section["id"], "status": "rendering", "progress": 0})
        reused = False
        if cached.exists():
            shutil.copy2(cached, target)
            length = probe(target)["duration"]
            reused = True
        else:
            length = render_section(section, target)
            temporary = CACHE / f".{key}.{os.getpid()}.mp4"
            shutil.copy2(target, temporary)
            os.replace(temporary, cached)
        normalized.append(target)
        durations.append(length)
        state.append(
            {
                "id": section["id"],
                "type": section["type"],
                "status": "completed",
                "progress": 100,
                "duration": round(length, 3),
                "cached": reused,
            }
        )
        progress(
            5 + round(62 * (index + 1) / total_items),
            "Section " + section["id"],
            {"id": section["id"], "status": "completed", "progress": 100},
        )
    progress(70, "Assembling timeline")
    picture = WORK / "picture.mp4"
    assembled, starts = combine(
        [{"path": path, "transition": section["transitionIn"]} for path, section in zip(normalized, sections)],
        durations,
        picture,
    )
    # Probe the encoded track to keep captions and audio aligned to its clock.
    total = probe(picture)["duration"]
    if total > 3600.15:
        raise RuntimeError("Timeline exceeds one hour")
    if abs(total - assembled) > 0.25:
        raise RuntimeError(f"Timeline duration mismatch: expected {assembled:.2f}s, got {total:.2f}s")
    progress(82, "Mixing audio")
    mixed = WORK / "mixed.mp4"
    mix_audio(picture, manifest.get("audio", {}), mixed, total)
    final = JOB / "video.mp4"
    shutil.copy2(mixed, final)
    run(["ffmpeg", "-y", "-loglevel", "error", "-i", final, "-vn", "-c:a", "copy", JOB / "audio.m4a"])
    progress(89, "Creating captions")
    captions(sections, starts, total)
    for index, section in enumerate(sections):
        state[index].update(
            {
                "start": round(starts[index], 3),
                "end": round(starts[index] + durations[index], 3),
                "file": f"section-{section['id']}.mp4",
            }
        )
        shutil.copy2(normalized[index], JOB / state[index]["file"])
    progress(93, "Creating thumbnail")
    choice = manifest.get("thumbnail")
    if choice:
        position = next(i for i, section in enumerate(sections) if section["id"] == choice["sectionId"])
        thumbnail_at = starts[position] + float(choice.get("at", 0.5))
        thumbnail_at = min(max(0, thumbnail_at), max(0, total - 0.1))
    else:
        thumbnail_at = min(1.0, max(0, total / 2))
    run(
        [
            "ffmpeg",
            "-y",
            "-loglevel",
            "error",
            "-ss",
            f"{thumbnail_at:.3f}",
            "-i",
            final,
            "-frames:v",
            "1",
            "-q:v",
            "2",
            JOB / "thumbnail.jpg",
        ]
    )
    resolved = {
        "title": manifest["title"],
        "renderer": RENDERER,
        "format": manifest["format"],
        "duration": round(total, 3),
        "durationSeconds": round(total, 3),
        "sections": [
            {
                **{key: value for key, value in section.items() if key not in ("overlays", "visual")},
                **state[index],
            }
            for index, section in enumerate(sections)
        ],
    }
    (JOB / "timeline.json").write_text(json.dumps(resolved, indent=2) + "\n")
    (JOB / "script.json").write_text(
        json.dumps({"title": manifest["title"], "engine": "production", "language": "en", "lines": []}) + "\n"
    )
    files = {
        "video": "video.mp4",
        "audio": "audio.m4a",
        "captions": "captions.srt",
        "vtt": "captions.vtt",
        "thumbnail": "thumbnail.jpg",
        "timeline": "timeline.json",
    }
    for section in sections:
        files["section_" + section["id"].replace("-", "_")] = f"section-{section['id']}.mp4"
    progress(97, "Packing files")
    with zipfile.ZipFile(JOB / "download.zip", "w", compression=zipfile.ZIP_STORED) as bundle:
        for name in files.values():
            bundle.write(JOB / name, arcname=name)
    files["bundle"] = "download.zip"
    (JOB / "result.json").write_text(
        json.dumps({"files": files, "duration": round(total, 3), "sections": state}, indent=2) + "\n"
    )
    progress(100, "completed")


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        print(f"Production render failed: {error}", file=sys.stderr, flush=True)
        sys.exit(1)
