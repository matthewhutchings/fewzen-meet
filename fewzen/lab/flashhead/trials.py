"""Generate independent listening examples using the local Fable voice."""

LINES = {
    "calls": "Beth, could you move both calls to five thirty?",
    "figures": "Please send me the final figures before lunch.",
    "tomorrow": "I've been thinking about that. Maybe we can talk tomorrow.",
}


if __name__ == "__main__":
    import json

    import soundfile as sf
    from voices import Kokoro, lab, rate

    voice = Kokoro()
    for name, text in LINES.items():
        wave, cues = voice.speak(text, "fable")
        target = lab / "samples" / f"contact-{name}.wav"
        sf.write(target, wave, rate)
        target.with_suffix(".phones.json").write_text(json.dumps(cues))
