"""Speech-driven 3D poses for the registered portraits at 25 Hz."""

import numpy as np
import cv2
from accelerate import weights, cache, root, lab
from ampixa_talkinghead.onnx_runtime import Networks, OneStepMotion
from ampixa_talkinghead.ops.audio2motion import Audio2Motion
from ampixa_talkinghead.ops.condition_handler import ConditionHandler
from ampixa_talkinghead.ops.motion_stitch import MotionStitch
from scipy.ndimage import gaussian_filter1d
from widescreen import sets, composite

FPS = 25
STEP = 640
EYES = [11, 13, 15, 16, 18]
LIPS = [6, 12, 14, 17, 19, 20]


def prepare_portraits():
    """Segment each original only once. Retain the real hair and shirt texture."""
    import onnxruntime as ort

    rooms = cv2.imread(str(root / "fewzen/avatar/rooms.png"))
    opts = ort.SessionOptions()
    opts.intra_op_num_threads = 4
    mat = ort.InferenceSession(
        str(cache / "models/modnet.onnx"), opts, providers=["CPUExecutionProvider"]
    )
    for i, (name, file, top) in enumerate(sets):
        photo = cv2.imread(str(root / file))
        crop = cv2.resize(
            photo[top : top + 1122], (512, 512), interpolation=cv2.INTER_AREA
        )
        bg = composite(mat, rooms[i * 384 + 3 : (i + 1) * 384 - 3], photo, top, name)(
            crop
        )
        if not cv2.imwrite(str(lab / f"{name}-source.png"), bg):
            raise OSError("Unable to write portrait")


def quiet_runs(active):
    edges = np.diff(np.r_[0, (~active).astype(int), 0])
    return list(zip(np.where(edges == 1)[0], np.where(edges == -1)[0]))


def articulation(audio, driver):
    """Relax the portrait smile and strengthen the driver's rounded vowels.

    Use the learned lip and jaw controls first. Weak high-frequency energy
    allows slightly more rounding on voiced sounds. No text timings required.
    """
    blocks = audio.reshape(-1, STEP)
    power = abs(np.fft.rfft(blocks * np.hanning(STEP), axis=1)[:, :160]) ** 1.4
    bright = power[:, 64:].sum(1) / (power[:, 6:].sum(1) + 1e-6)
    roundness = np.array([d["exp"][0, 43] for d in driver])
    roundness = np.clip((roundness - 0.001) / 0.006, 0, 1)
    gain = 0.004 + 0.014 * roundness * (1 - 0.65 * np.clip(bright * 4, 0, 1))
    return gaussian_filter1d(gain, 0.87)


def phrasing(wav, seed):
    """Keep consonants under neural control. Settle only across a pause."""
    amp = np.sqrt(np.mean(wav.reshape(-1, STEP) ** 2, axis=1))
    scale = max(1e-4, float(np.quantile(amp, 0.92)))
    level = amp / scale
    rng = np.random.default_rng(seed)
    n = len(level)
    t = np.arange(n)
    active = level > 0.04
    rests = quiet_runs(active)
    engaged = np.ones(n, dtype="f")
    blink = np.zeros(n, dtype="f")
    yaw = blink.copy()
    pitch = blink.copy()
    gaze = blink.copy()
    lift = blink.copy()
    last = -int(rng.integers(40, 62))
    pauses = []
    for a, b in rests:
        if b - a >= 4 or a == 0 or b == n:
            engaged[a:b] = 0
        if b - a >= 5 and 0 < a and b < n:
            pauses.append(a)
    engaged = gaussian_filter1d(engaged, 1.15, mode="nearest")
    # Short asymmetric blinks close faster than they open. Prefer boundaries.
    while last + 67 < n - 6:
        target = last + int(rng.integers(79, 111))
        choices = [a for a in pauses if last + 65 < a < min(last + 139, n - 6)]
        at = min(choices, key=lambda a: abs(a - target)) if choices else target
        if at >= n - 6:
            break
        dt = t - at
        blink += np.exp(-0.5 * (dt / np.where(dt <= 0, 1.03, 1.84)) ** 2)
        last = at
    # Small eye movements with fixation between them. Return gaze to camera.
    for j, a in enumerate(pauses):
        direction = rng.choice([-1.0, 1.0])
        duration = min(16, max(6, next(b - a for start, b in rests if start == a)))
        gaze += (
            direction
            * 1.6
            * (np.tanh((t - a + 2) / 1.2) - np.tanh((t - a - duration) / 1.3))
            * 0.5
        )
        yaw += direction * 1.25 * np.exp(-0.5 * ((t - a - 6) / 7.5) ** 2)
        pitch += 1.35 * np.exp(-0.5 * ((t - a - 3) / 4.3) ** 2)
    # Use a few prominent syllables to move the brow and head, never every beat.
    emphasis = gaussian_filter1d(level, 2.0)
    for start in range(0, n, 60):
        end = min(n, start + 46)
        peak = start + int(emphasis[start:end].argmax())
        if emphasis[peak] < 0.36:
            continue
        lift += np.exp(-0.5 * ((t - peak + 3) / 5.0) ** 2)
        pitch += 1.55 * np.exp(-0.5 * ((t - peak - 1) / 3.2) ** 2) - 0.82 * np.exp(
            -0.5 * ((t - peak + 5) / 4.2) ** 2
        )
    return engaged, blink, gaze, yaw, pitch, lift


# Measured in local expression coordinates on the registered portraits.
NEUTRAL_OFFSETS = {"business": 0.020, "studio": 0.021, "relaxed": 0.025}


def mouth_offsets(name, activity, brow, track):
    """Keep the resting correction active in gaps, including within a line."""
    spoken = activity if track is None else activity * track.speech
    rest = (1 - spoken) * NEUTRAL_OFFSETS[name]
    voiced = (0.013 - 0.004 * np.minimum(1, brow)) * spoken
    if track is not None and track.smile is not None:
        rest *= 1 - track.smile
        voiced *= 1 - track.smile
    return rest, voiced


class Director:
    def __init__(self, *, film_mouth=False):
        self.film_mouth = film_mouth
        self.nets = Networks()
        self.portraits = {}
        with np.load(weights / "common/defaults.npz") as data:
            self.limits = data["kw.v_min_max_for_clip"]

            self.template = {
                "sc": data["kw.ch_info.sc"],
                "eye_open_lst": [data["kw.ch_info.eye_open_lst.0"]],
                "eye_ball_lst": [data["kw.ch_info.eye_ball_lst.0"]],
                "x_s_info_lst": [
                    {
                        k.rsplit(".", 1)[1]: data[k]
                        for k in data
                        if k.startswith("kw.ch_info.x_s_info_lst.0.")
                    }
                ],
            }

    def portrait(self, name):
        if name not in self.portraits:
            if name not in [s[0] for s in sets]:
                raise ValueError("Unknown portrait")
            bg = cv2.imread(str(lab / f"{name}-source.png"))
            # Keep a feathered falloff below the collar and outside the head.
            face = bg[:512, 256:768]
            rgb = cv2.resize(face[:, :, ::-1], (256, 256), interpolation=cv2.INTER_AREA)
            # Use full-precision source analysis. The compressed extractor
            # overestimates the scale of these portraits by nearly a factor of two.
            import torch
            import render as lp

            with torch.inference_mode():
                x = (
                    torch.tensor(rgb.copy(), device=lp.device)
                    .permute(2, 0, 1)[None]
                    .float()
                    / 255
                )
                result = lp.model("motion_extractor", lp.MotionExtractor)(x)
                info = {k: v.cpu().numpy() for k, v in result.items()}
                appearance = lp.model(
                    "appearance_feature_extractor", lp.AppearanceFeatureExtractor
                )
                # LivePortrait eye poses are registered 36 px above their square
                # crop in the 16:9 scene. Keep the rest of the volume unchanged.
                views = [x]
                for pose in (0, 5, 4):
                    frame = cv2.imread(str(lab / name / f"{pose}-0.png"))
                    shifted = cv2.copyMakeBorder(
                        frame[36:], 0, 36, 0, 0, cv2.BORDER_REPLICATE
                    )
                    rgb = cv2.resize(
                        shifted[:, :, ::-1], (256, 256), interpolation=cv2.INTER_AREA
                    )
                    views.append(
                        torch.tensor(rgb.copy(), device=lp.device)
                        .permute(2, 0, 1)[None]
                        .float()
                        / 255
                    )
                base, neutral, half, closed = appearance(torch.cat(views)).cpu().numpy()
                y, u = np.mgrid[:64, :64]
                mask = (
                    np.clip((10 - abs(y - 26)) / 5, 0, 1)
                    * np.clip((14 - abs(u - 32)) / 6, 0, 1)
                ).astype("f")
                f = np.stack(
                    [
                        base,
                        base + mask * (half - neutral),
                        base + mask * (closed - neutral),
                    ]
                )
            self.portraits[name] = (bg, info, f)
        return self.portraits[name]

    def predict(self, audio, seed):
        n = len(audio) // STEP
        lead = 7
        pad = lead + 8
        features = self.nets.audio_features(
            np.pad(audio, (lead * STEP, 8 * STEP)), n + pad
        )
        rng = np.random.default_rng(seed)
        model = Audio2Motion(
            OneStepMotion(
                self.nets, lambda: rng.standard_normal((1, 80, 265), dtype="f")
            )
        )
        ch = ConditionHandler()
        ch.setup(self.template, 4)
        model.setup(
            ch.x_s_info_0,
            fix_kp_cond=1,
            fix_kp_cond_dim=(0, 202),
            sampling_timesteps=1,
            v_min_max_for_clip=self.limits,
        )
        cond = ch(features, 0)
        seq = None
        for start in range(0, len(cond), model.valid_clip_len):
            window = cond[start : start + 80]
            seq = model(
                np.pad(window, ((0, 80 - len(window)), (0, 0)), mode="edge")[None], seq
            )
            if seq.shape[1] >= len(cond):
                break
        return model.cvt_fmt(seq[:, : len(cond)]), lead

    def direct(self, name, audio, seed=21, live=False, previous=False, track=None):
        bg, info, f = self.portrait(name)
        n = (len(audio) + STEP - 1) // STEP
        if not n:
            raise ValueError("No samples")
        audio = np.pad(audio, (0, n * STEP - len(audio)))
        motion, start = self.predict(audio, seed)
        resting = {
            k: np.mean([d[k] for d in motion[: start - 2]], axis=0) for k in motion[0]
        }
        driver = motion[start : start + n]
        stitch = MotionStitch(self.nets.stitch)
        stitch.setup(
            N_d=n,
            use_d_keys={"exp": 1.1, "pitch": 0.95, "yaw": 0.95, "roll": 0.9, "t": 0.65},
            relative_d=True,
            drive_eye=True,
            delta_eye_arr=np.zeros((1, 63), "f"),
            delta_eye_open_n=0,
            x_s_info=info,
            d0=resting,
            is_image_flag=True,
            ch_info=self.template,
            flag_stitching=True,
        )
        activity, blink, gaze, yaw, pitch, brow = phrasing(
            audio, None if live else seed
        )
        # Bring head and gaze back to the idle camera pose without tapering
        # the speech controls. In a standalone video, leave the pose natural.
        envelope = np.ones(n)
        if track is not None:
            # Only the audio model's pose residual is gated by the speaker.
            # The underlying 3D performance runs throughout the conversation.
            envelope = track.speech * 0.46
            pitch, yaw, blink = track.pitch, track.yaw, track.blink
            gaze = np.zeros(n)
        elif live:
            elapsed = np.arange(n)
            phase = np.clip(np.minimum(elapsed / 6, (n - 1 - elapsed) / 11), 0.0, 1.0)
            envelope = phase * phase * (3.0 - 2.0 * phase)
            pitch *= envelope
            yaw *= envelope
            gaze *= envelope
            blink *= envelope
        expression = np.stack([d["exp"] - resting["exp"] for d in driver]).reshape(
            n, 21, 3
        )
        upper = gaussian_filter1d(expression, 1.5, axis=0)
        upper[:, LIPS + EYES] = 0
        rounding = articulation(audio, driver)
        if self.film_mouth:
            # Retain the network's own rounding. The additional acoustic
            # heuristic can double the pucker on weakly voiced syllables.
            rounding *= 0.20
        threshold, excursion = (0.028, 0.022) if previous else (0.023, 0.017)
        rest, voiced = mouth_offsets(name, activity, brow, track)
        dest = []
        for i, d in enumerate(driver):
            delta = np.clip(upper[i], -0.006, 0.006) * 0.60
            # Compress large excursions of the jaw, without softening closures.
            opening = d["exp"][0, 58] - resting["exp"][0, 58]
            if opening > threshold:
                d["exp"][0, 58] = (
                    resting["exp"][0, 58]
                    + threshold
                    + excursion * np.tanh((opening - threshold) / excursion)
                )
            # Shift the corners together before the vowel. Do this in the
            # expression space, prior to head rotation and neural rendering.
            delta[14, 1] += rounding[i] * activity[i]
            delta[17, 2] -= rounding[i] * activity[i] * 0.52
            delta[EYES] = 0
            delta[[11, 15], 0] += gaze[i] * 0.001
            delta[1, 1] += 0.0018 * brow[i]
            delta[2, 1] -= 0.0018 * brow[i]
            if track is not None:
                delta *= track.speech[i]
                delta += track.expression[i]
            if not previous:
                delta[14, 1] += rest[i] + voiced[i]
                delta[17, 2] -= 0.34 * rest[i] + 0.42 * voiced[i]
                delta[20, 1] += 0.10 * rest[i] + 0.18 * voiced[i]
            if live or track is not None:
                d["t"] = resting["t"] + (d["t"] - resting["t"]) * envelope[i]
            src, kp = stitch(
                info,
                d,
                delta_exp=delta.reshape(1, -1),
                delta_pitch=pitch[i],
                delta_yaw=yaw[i],
                **({"delta_roll": track.roll[i]} if track is not None else {}),
                pose_gain=envelope[i],
                vad_alpha=float(activity[i]),
            )
            dest.append(kp)
        opened = np.clip(1 - blink / 0.55, 0, 1)
        shut = np.clip((blink - 0.55) / 0.45, 0, 1)
        return (
            bg,
            f,
            src,
            np.concatenate(dest),
            np.stack([opened, 1 - opened - shut, shut], axis=1),
        )


def feather():
    x = np.minimum(1, np.minimum(np.arange(512), np.arange(511, -1, -1)) / 68)
    y = np.minimum(1, np.minimum(np.arange(512) / 32, np.arange(511, -1, -1) / 95))
    w = (x[None] * y[:, None]).astype("f")
    return (w * w * (3 - 2 * w))[:, :, None]


class Portrait:
    def __init__(self, bg):
        self.bg = bg
        self.mask = feather()
        self.fixed = (1 - self.mask) * bg[:512, 256:768]

    def patch(self, frame):
        # Restore fine contrast lost in the small decoder.
        sharp = cv2.addWeighted(
            frame, 1.56, cv2.GaussianBlur(frame, (5, 5), 1.1), -0.56, 0
        )
        return (sharp * self.mask + self.fixed).astype("uint8")

    def wide(self, frame):
        out = self.bg.copy()
        out[:512, 256:768] = self.patch(frame)
        return out
