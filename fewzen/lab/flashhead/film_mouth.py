"""Optional dialogue treatment for offline films."""

import numpy as np
import cv2
from flashhead.stable import StableMouth, lip_mask
from flashhead.finish import opening
from oral import ramp


class FilmMouth(StableMouth):
    def motion(self, source, poses, audio, phones):
        result, cues = super().motion(source, poses, audio, phones)
        # Ease large excursions in 3D, leaving the contacts and quiet
        # release untouched. Preserve relative lip and jaw travel.
        gap = (
            result[:, 19, 1] - result[:, 20, 1] - (source[0, 19, 1] - source[0, 20, 1])
        )
        extra = np.maximum(gap - 0.022, 0)
        amount = 0.31 * extra * (1 - 0.8 * cues[:, 0])
        result = result.copy()
        result[:, 19, 1] -= 0.74 * amount
        result[:, 20, 1] += 0.26 * amount
        return result, cues

    def _exposure(self, shape, p, raw, anchor, contact):
        up, lo = super()._exposure(shape, p, raw, anchor, contact)
        dental, labial, raised = contact
        # Lower teeth sit behind the lower lip, in the shadow of the
        # incisors. Reveal them chiefly on spread vowels.
        spread = ramp((shape.width / shape.scale - 34) / 22)
        up *= 0.50 + 0.50 * spread + 0.20 * labial * (1 - spread)
        lo *= (0.38 + 0.62 * spread) * (1 - 0.35 * raised)
        return up, lo

    def _illuminate(self, raw, learned, tongue, shape, labial):
        # Avoid retaining the decoder's second, moving row of incisors.
        # Keep low frequency falloff towards the corners and a warm floor
        # even on the dark rounded vowels.
        spread = ramp((shape.width / shape.scale - 31) / 23)
        color = learned.copy()
        enamel = ramp((color[:, :, 1] - 60) / 82)
        lower = ramp((shape.depth - 4) / 5)
        # Shade behind the upper teeth and along the oral commissures.
        edge = ramp(shape.distance / 3.6)
        color *= (0.76 + 0.24 * edge)[:, :, None]
        color *= (1 - 0.14 * lower * enamel)[:, :, None]
        # Present the tongue behind the incisors even when the driver
        # predicts pure shadow. Avoid lifting the whole cavity to flat red.
        soft = 1 - enamel
        color += (soft * (1 - ramp((color[:, :, 1] - 6) / 42)))[:, :, None] * np.array(
            [6, 6, 14], "f"
        )
        detail = raw - cv2.GaussianBlur(raw, (7, 7), 1.15)
        color += np.clip(detail, -26, 26) * 0.20
        mix = 0.11 + 0.06 * spread
        return color + mix * (raw - color)

    def render(self, im, p, contact, *, shape=None):
        if shape is None:
            shape = opening(p)
        super().render(im, p, contact, shape=shape)
        if shape is None:
            return
        x, y = shape.cx, shape.cy
        roi = im[y - 26 : y + 28, x - 50 : x + 50]
        lips = abs(lip_mask(p, shape))
        # Keep the portrait lip texture without pushing red highlights
        # as the lip unfolds. Preserve luminance and natural edge softness.
        tone = roi.astype("f")
        gray = cv2.cvtColor(tone, cv2.COLOR_BGR2GRAY)
        glare = ramp((gray - 132) / 60)
        change = 0.17 * (gray[:, :, None] - tone) - glare[:, :, None] * 12
        roi[:] = np.clip(tone + lips[:, :, None] * change + 0.5, 0, 255).astype("uint8")
