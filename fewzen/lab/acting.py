"""One motion clock for the head, face and upper body across conversational turns."""

from dataclasses import dataclass

import numpy as np
from scipy.ndimage import gaussian_filter1d
from scipy.signal import find_peaks


@dataclass
class Track:
    """Angles in degrees, local expression coefficients and torso controls at 25 Hz."""

    pitch: np.ndarray
    yaw: np.ndarray
    roll: np.ndarray
    blink: np.ndarray
    expression: np.ndarray
    speech: np.ndarray
    body: np.ndarray
    smile: np.ndarray | None = None


def ease(x):
    x = np.clip(x, 0, 1)
    return x * x * (3 - 2 * x)


def dialogue(audio, turns):
    """Only the reply windows drive the jaw. Keep the original mix for export."""
    duration = len(audio) / 16000
    samples = np.zeros_like(audio)
    spans, phones = [], []
    for i, turn in enumerate(turns):
        start, reply = float(turn["start"]), float(turn["reply"])
        end = float(
            turn.get("end", turns[i + 1]["start"] if i + 1 < len(turns) else duration)
        )
        if not (0 <= start <= reply < end <= duration + 0.001) or (
            i and start < spans[-1][2]
        ):
            raise ValueError(
                "Expected ordered, non-overlapping turns within the recording"
            )
        a, b = round(reply * 16000), round(end * 16000)
        samples[a:b] = audio[a:b]
        phones.append((" ", reply))
        phones.extend((p, reply + t) for p, t in turn.get("phones", []))
        waiting = np.clip(float(turn.get("frameDelay", 700)) / 1000, 0, reply - start)
        spans.append((start, reply, end, reply - waiting))
    if not spans:
        raise ValueError("No reply windows")
    return samples, spans, phones


def performance(audio, spans, seed=21, offset=0.0, upper_body=False, reactions=False):
    """Compose fixations, posture and phrase gestures before neural deformation."""
    samples = np.pad(audio, (0, -len(audio) % 640)).reshape(-1, 640)
    time = offset + np.arange(len(samples)) / 25
    rng = np.random.default_rng(seed)
    power = np.sqrt(np.mean(samples**2, axis=1))
    power = np.clip(power / max(0.001, np.percentile(power, 96)), 0, 1.25)
    energy = gaussian_filter1d(power, 1.85)

    def pulse(at, width):
        return np.exp(-0.5 * ((time - at) / width) ** 2)

    def hold(a, b, attack, release):
        return ease((time - a) / attack) * ease((b - time) / release)

    def sway(period, phase):
        return np.sin(time * (2 * np.pi / period) + phase)

    # A shared changing posture, with the smaller adjustments lagging the spine.
    breath = np.sin(time * 1.51 + 0.54 * sway(10.7, 0.1) - 1.2)
    lean = 0.65 * sway(12.9, -0.95) + 0.29 * sway(7.3, 0.9)
    forward = 0.45 * sway(10.5, 0.9) + 0.28 * sway(6.8, 1.7)
    shrug = 0.31 * sway(8.1, 2.6)
    yaw = 1.35 * sway(9.2, -0.8) + 0.85 * sway(4.9, 2.2) + 0.22 * sway(2.6, 1)
    pitch = 0.61 * sway(5.4, 1.8) + 0.30 * sway(2.8, 0.5) + 0.24 * breath
    roll = 1.24 * sway(10.9, 2.1) + 0.42 * sway(4.2, 0.9)
    brow = 0.15 * sway(5.9, 0.1)
    gaze = 0.20 * sway(5.75, 2.0)
    down = np.zeros_like(time)
    speech = np.zeros_like(time)
    blinks = []
    for i, (start, reply, end, thinking) in enumerate(spans):
        speech += hold(reply - 0.11, end + 0.13, 0.23, 0.29)
        if reply - start < 0.35:
            continue
        # Follow the question. The eyes move first, then head and shoulders.
        side = (-1, 1, 1, -1, 1)[i % 5]
        listening = hold(start - 0.1, reply + 0.15, 0.7, 0.65)
        forward += (0.6 if i % 2 == 0 else -0.25) * listening
        lean += side * 0.42 * listening
        roll += side * 1.5 * listening
        yaw -= 1.2 * side * listening
        brow += (0.8 if i % 3 != 1 else -0.32) * pulse(start + 0.73, 0.29)
        if thinking - start > 1.15:
            at = thinking - rng.uniform(0.11, 0.38)
            pitch += 0.63 * pulse(at - 0.25, 0.16) - (
                2.85 if i % 2 == 0 else 1.4
            ) * pulse(at, 0.135)
            pitch += 0.55 * pulse(at + 0.26, 0.15)
            shrug += side * 0.33 * pulse(at + 0.08, 0.24)
        if reply - thinking > 0.48:
            look = min(thinking + 0.12, reply - 0.44)
            back = min(reply - 0.12, look + rng.uniform(0.55, 1.25))
            gaze += side * 1.34 * hold(look - 0.06, back, 0.12, 0.105)
            down += (0.74 if i % 2 else 0.39) * hold(look, back + 0.07, 0.14, 0.13)
            yaw += side * 3.65 * hold(look, back + 0.38, 0.45, 0.49)
            pitch -= 1.95 * pulse((look + back) / 2 + 0.12, 0.32)
            brow -= 0.35 * pulse(look + 0.25, 0.29)
            blinks.append(look if i % 2 else back - 0.06)
        # Inhale before taking the floor, then settle into the first phrase.
        breath += 0.83 * pulse(reply - 0.18, 0.31)
        pitch += 1.1 * pulse(reply - 0.13, 0.24)
        brow += 0.65 * pulse(reply + 0.02, 0.23)
        shrug -= side * 0.48 * pulse(reply - 0.13, 0.43)

    peaks = find_peaks(energy, distance=38, prominence=0.16, height=0.4)[0]
    for j, frame in enumerate(peaks):
        at = time[frame]
        weight = min(1, energy[frame] * 1.18)
        side = 1 if j % 3 == 1 else -1
        brow += 0.84 * weight * pulse(at - 0.14, 0.19)
        pitch += weight * (
            0.88 * pulse(at - 0.23, 0.15) - 1.75 * pulse(at + 0.05, 0.14)
        )
        yaw += side * weight * 1.14 * pulse(at, 0.36)
        roll += side * 0.46 * pulse(at - 0.08, 0.25)
        shrug -= side * weight * 0.32 * pulse(at + 0.12, 0.22)
        if j % 3 == 1:
            gaze -= side * 0.59 * hold(at - 0.47, at - 0.09, 0.1, 0.08)

    # Select saccades and blinks on the same clock, including between turns.
    at = rng.uniform(0.65, 1.7)
    while at < time[-1] + 0.5:
        if all(abs(at - b) > 0.75 for b in blinks):
            gaze += rng.uniform(-0.63, 0.63) * hold(
                at, at + rng.uniform(0.25, 0.71), 0.09, 0.11
            )
        at += rng.uniform(1.16, 2.55)
    at = rng.uniform(1.05, 2.5)
    while at < time[-1] + 0.25:
        if all(abs(at - b) > 1.75 for b in blinks):
            blinks.append(at)
        at += rng.uniform(3.05, 4.45)
    blink = np.zeros_like(time)
    for at in blinks:
        blink = np.maximum(blink, pulse(at, np.where(time < at, 0.043, 0.079)))

    speech = np.clip(speech, 0, 1)
    brow = np.clip(brow, -0.7, 1.25)
    exp = np.zeros((len(time), 21, 3), "f")
    exp[:, 2, 1] -= 0.011 * brow
    exp[:, 1, 1] += 0.004 * brow
    exp[:, 13, 1] += 0.0017 * brow
    exp[:, 16, 1] += 0.0020 * brow
    exp[:, 11, 0] += 0.0052 * gaze
    exp[:, 15, 0] += 0.0055 * gaze
    exp[:, [11, 15], 1] += 0.0041 * down[:, None]
    exp[:, [3, 7], 1] -= 0.0015 * energy[:, None]
    body = np.stack([lean, forward, breath, shrug], axis=1)
    if upper_body:
        body = seated(body, time, spans, peaks, energy)
    track = Track(pitch, yaw, roll, blink, exp, speech, body)
    if reactions:
        from reactions import accompany

        accompany(track, time, energy)
    return track


def seated(body, time, spans, peaks, energy):
    """Carry weight on one arm, shift in the chair and gesture on phrase beats."""
    lean, forward, breath, shrug = body.T

    def shift(t):
        # Move between supported positions, leaving time at each one. This
        # function is continuous even if a new camera packet starts mid-shift.
        index = (t + 1.35) / 4.9
        k = np.floor(index)

        def weight(i):
            return 0.68 * np.sin(i * 2.04 - 0.47) + 0.28 * np.cos(i * 3.14 - 0.87)

        return weight(k) + ease((index - k - 0.17) / 0.46) * (weight(k + 1) - weight(k))

    def pulse(at, width):
        return np.exp(-0.5 * ((time - at) / width) ** 2)

    balance = shift(time)
    follow = shift(time - 0.24)
    lean = 0.72 * lean + 0.39 * balance
    forward = 0.78 * forward + 0.14 * shift(time + 2.41)
    turn = 0.61 * follow - 0.29 * shrug
    left = 0.17 - 0.25 * follow + 0.11 * np.sin(0.81 * time)
    right = 0.12 + 0.23 * follow + 0.12 * np.cos(1.03 * time + 0.4)
    for _, reply, end, _ in spans:
        # Prepare to speak, then return the forearms to support after the phrase.
        forward += 0.24 * pulse(reply + 0.32, 0.49) - 0.16 * pulse(end + 0.1, 0.58)
        breath += 0.26 * pulse(reply - 0.08, 0.32) - 0.31 * pulse(reply + 0.63, 0.52)
        left += 0.13 * pulse(reply + 0.2, 0.62)
        right -= 0.11 * pulse(end - 0.14, 0.45)
    for i, k in enumerate(peaks):
        # Not every stressed word gets a gesture. Motion begins at the torso.
        if i % 4 == 2:
            continue
        at = time[k]
        side = 1 if np.cos(at * 0.92) > 0.1 else -1
        strength = min(1.0, energy[k] * 1.26)
        turn += side * 0.42 * strength * pulse(at - 0.06, 0.43)
        shrug += side * 0.26 * strength * pulse(at, 0.32)
        reach = 0.55 * strength * pulse(at + 0.1, 0.37)
        if side > 0:
            right += reach
        else:
            left += reach
    return np.stack([lean, forward, breath, shrug, turn, left, right], axis=1)
