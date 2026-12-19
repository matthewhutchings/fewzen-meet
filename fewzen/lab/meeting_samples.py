"""Rebuild the Fable review clips and the earlier Daniel comparison lines."""

import numpy as np
import json
import soundfile as sf
from voices import Kokoro, lab

lines = {
    "morning": [
        ("Morning, Ben. Can you hear me okay?", 1.03, 0.46),
        ("Perfect.", 1.02, 0.235),
        (
            "Before we move on, could you walk me through the numbers from last week?",
            1.055,
            0.44,
        ),
    ],
    "tuesday": [("Would Tuesday at two work for you?", 0.97, 0)],
    "plan": [
        ("Yeah, that makes sense.", 1.01, 0.36),
        ("I think we've got two options here.", 1.035, 0.28),
        (
            "We could move the meeting back to Friday, or we could just do a quick call tomorrow morning.",
            1.07,
            0.38,
        ),
        ("What works best for you?", 1.01, 0.56),
    ],
    "studio": [
        ("I've had a look at the numbers, and I think we're pretty close.", 1.015, 0.3),
        ("Can I show you what I mean?", 1.025, 0.55),
    ],
    "home": [
        ("Okay, give me a second.", 1.015, 0.38),
        ("What was the name of the person you spoke to?", 1.02, 0.46),
    ],
}
if __name__ == "__main__":
    voice = Kokoro()
    for name, text in {
        "thursday": "I think Thursday at three works. Would five be better for you?",
        "thanks": "Yeah, absolutely. Let me give you a quick example.",
        "listen": "I see what you mean. Let me have a think about that.",
    }.items():
        wav, phones = voice.speak(text, "fable")
        sf.write(lab / f"samples/{name}.wav", wav, 24000)
        (lab / f"samples/{name}.phones.json").write_text(json.dumps(phones))
    for name, script in lines.items():
        lead = {"morning": 6000, "tuesday": 0}.get(name, 5280)
        parts = [np.zeros(lead)]
        for text, speed, pause in script:
            parts.extend(
                [voice.speak(text, "daniel", speed)[0], np.zeros(round(pause * 24000))]
            )
        sf.write(lab / "samples" / f"{name}.wav", np.concatenate(parts), 24000)
