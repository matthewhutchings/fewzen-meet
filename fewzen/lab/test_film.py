"""Offline film regression tests with synthetic speech and pose controls."""

import unittest
from unittest.mock import Mock, patch
import numpy as np
from film import emotion_weights, direction, contact_pass, shot_changes, FPS
from film_voice import narrate, rate, validate
from matthew import align
from voices import voices
from flashhead.film_mouth import FilmMouth
from flashhead.stable import StableMouth


class FilmTests(unittest.TestCase):
    def test_long_voice_checkpoint_and_limits(self):
        from tempfile import TemporaryDirectory
        from pathlib import Path

        item = dict(line="Hello.", cue="explain", pace=1, pause=350)
        script = dict(voice="matthew", engine="3d", lines=[item] * 31)
        with self.assertRaises(ValueError):
            validate(dict(script, engine="detail"))
        with self.assertRaises(ValueError):
            validate(dict(script, lines=[item] * 2001))
        engine = Mock()
        engine.speak.return_value = (np.full(rate, 0.2, "f"), [["n", 0.12]])
        with TemporaryDirectory() as folder:
            wav, turns = narrate(script, engine, Path(folder))
            resumed, timing = narrate(script, engine, Path(folder))
            self.assertEqual(engine.speak.call_count, 31)
            self.assertEqual(turns, timing)
            np.testing.assert_array_equal(resumed, wav)
            self.assertEqual(len(wav) % (rate // 30), 0)
            next(Path(folder).glob("*.npz")).write_bytes(b"broken")
            with (Path(folder) / "track").open("wb") as sink:
                narrate(script, engine, Path(folder), sink)
            self.assertEqual(engine.speak.call_count, 32)
            self.assertEqual((Path(folder) / "track").read_bytes(), wav.tobytes())

    def test_emotion_continues_across_gaps_and_blends_without_reset(self):
        t = np.arange(200) / 25
        spans = [(i, i, i + 1, i) for i in range(0, 8, 2)]
        beats = [
            {"emotion": "curiosity"},
            {},
            {"emotion": "concern"},
            {"emotion": "neutral"},
        ]
        curves = emotion_weights(t, spans, beats)
        np.testing.assert_array_equal(curves["curiosity"][25:90], 1)
        np.testing.assert_allclose((curves["curiosity"] + curves["concern"])[25:140], 1)
        self.assertGreater(curves["concern"][100], 0)
        self.assertLess(curves["concern"][100], 1)
        for curve in curves.values():
            np.testing.assert_array_equal(curve[165:], 0)
            self.assertLess(np.max(abs(np.diff(curve))), 0.13)

    def test_amusement_releases_and_explicit_smile_does_not_stack(self):
        audio = np.zeros(64000, "f")
        spans = [(0, 0, 1, 0), (2, 2, 3, 2)]
        beats = [
            dict(cue="explain", emotion="amusement", expression="smile"),
            dict(cue="explain"),
        ]
        with patch("reactions.accompany"):
            take = direction(audio, spans, beats)
        self.assertAlmostEqual(take.smile[35], 1)
        self.assertAlmostEqual(take.smile[60], 0.72)
        self.assertEqual(take.smile[-1], 0)
        self.assertLessEqual(take.smile.max(), 1)

    def test_narration_carries_emotion_until_explicit_reset(self):
        line = dict(line="Friday.", pace=1, pause=850, cue="explain")
        script = dict(
            voice="matthew",
            lines=[
                dict(line, emotion="confidence"),
                line,
                dict(line, emotion="neutral"),
            ],
        )
        engine = Mock()
        engine.speak.return_value = (np.full(rate, 0.2, "f"), [["f", 0.12]])
        _, turns = narrate(script, engine)
        self.assertEqual(
            [x["emotion"] for x in turns], ["confidence", "confidence", "neutral"]
        )
        for call in engine.speak.call_args_list:
            self.assertEqual(call.args[0], "Friday.")
        line["emotion"] = "invalid"
        with self.assertRaisesRegex(ValueError, "emotion"):
            validate(script)

    def test_expression_only_affects_selected_pause(self):
        spans = [(0, 0, 1, 0), (2, 2, 3, 2)]
        audio = np.zeros(64000, "f")

        def take(expression=None):
            first = dict(cue="invite")
            if expression:
                first["expression"] = expression
            return direction(audio, spans, [first, dict(cue="question")])

        with patch("reactions.accompany"):
            neutral = take()
            np.testing.assert_array_equal(neutral.smile, 0)
            for key, field in (
                ("smile", "smile"),
                ("thinking", "pitch"),
                ("looking", "yaw"),
            ):
                directed = take(key)
                diff = getattr(directed, field) - getattr(neutral, field)
                self.assertGreater(abs(diff[35]), 0.9)
                np.testing.assert_array_equal(diff[:16], 0)
                np.testing.assert_array_equal(diff[50:], 0)
                np.testing.assert_array_equal(
                    directed.expression[50:], neutral.expression[50:]
                )
                if key != "smile":
                    np.testing.assert_array_equal(directed.smile, 0)

    def test_expression_stays_out_of_narration(self):
        line = dict(
            line="Friday.", pace=1, pause=850, cue="explain", expression="thinking"
        )
        script = dict(voice="matthew", lines=[line])
        engine = Mock()
        engine.speak.return_value = (np.full(rate, 0.2, "f"), [["f", 0.12]])
        _, turns = narrate(script, engine)
        self.assertEqual(engine.speak.call_args.args[0], "Friday.")
        self.assertEqual(turns[0]["expression"], "thinking")
        line["expression"] = "simle"
        with self.assertRaisesRegex(ValueError, "expression"):
            validate(script)

    def test_restrained_mouth_keeps_contacts_and_limits_wide_openings(self):
        src = np.zeros((1, 21, 3), "f")
        controls = np.zeros((4, 21, 3), "f")
        controls[:, 19, 1] = [0, 0.015, 0.06, 0.06]
        cues = np.zeros((4, 3), "f")
        cues[3, 0] = 1
        model = FilmMouth.__new__(FilmMouth)
        with patch.object(StableMouth, "motion", return_value=(controls, cues)):
            adjusted, _ = model.motion(src, controls, np.zeros(2560), [])
        np.testing.assert_array_equal(adjusted[:2], controls[:2])
        np.testing.assert_array_equal(adjusted[:, :19], controls[:, :19])
        gap = adjusted[:, 19, 1] - adjusted[:, 20, 1]
        self.assertGreater(gap[2], 0.022)
        self.assertLess(gap[2], gap[3])
        self.assertLess(gap[3], 0.06)

    def test_local_voice_is_film_only_and_accepts_per_line_retakes(self):
        self.assertNotIn("matthew", voices)
        line = dict(line="A new line.", pace=1, pause=350, cue="explain", seed=405)
        script = dict(voice="matthew", lines=[line])
        engine = Mock()
        engine.speak.return_value = (np.full(rate, 0.2, "f"), [["n", 0.12]])
        narrate(script, engine)
        engine.speak.assert_called_once_with("A new line.", "matthew", 1, seed=405)
        for seed in (-1, 2**32, "217", False):
            with self.assertRaises(ValueError):
                validate(dict(script, lines=[dict(line, seed=seed)]))
        with self.assertRaises(ValueError):
            validate(dict(script, voice="unknown"))

    def test_translated_film_requires_the_multilingual_voice(self):
        line = dict(line="¿Qué pasa después?", pace=1, pause=350, cue="question")
        script = dict(language="es", voice="matthew", lines=[line])
        validate(script)
        for code in ("de", "fr"):
            validate(dict(script, language=code))
        for invalid in (dict(voice="fable"), dict(language="unknown"), dict(language="it"), dict(speech={"generator":"classic"})):
            with self.assertRaises(ValueError):
                validate({**script, **invalid})

    def test_retime_a_local_pause_and_clamp_last_padded_frame(self):
        def tone(hz):
            return np.sin(2 * np.pi * hz * np.arange(rate // 4) / rate)

        a, b, c = map(tone, [310, 1260, 530])
        template = np.concatenate([a, b, c])
        # The first vowel remains in place. A pause precedes the final vowel.
        take = np.concatenate([a, b, np.zeros(rate // 6), c])
        before = take.copy()
        phones = [("a", 0.125), ("b", 0.375), ("c", 0.625), (".", 0.75), (" ", 0.75)]
        mapped = align(template, phones, take)
        self.assertEqual([p for p, _ in mapped], [p for p, _ in phones])
        ends = np.array([t for _, t in mapped])
        self.assertTrue(np.all(np.diff(ends) >= 0))
        self.assertAlmostEqual(ends[0], 0.125, delta=0.05)
        self.assertAlmostEqual(ends[2], 0.625 + 1 / 6, delta=0.05)
        self.assertAlmostEqual(ends[-1], len(take) / rate, places=5)
        np.testing.assert_array_equal(take, before)

    def test_script_clock_pronunciation_and_gaps(self):
        spoken = []

        class Voice:
            def speak(self, words, voice, speed):
                spoken.append(words)
                samples = np.full(rate, 0.2, dtype="f")
                samples[:1080] = samples[-3000:] = 0
                return samples, [["p", 0.12]]

        line = dict(line="At Fewzen.", pace=1, pause=350, cue="question")
        script = dict(
            voice="matthew", pronunciation={"Fewzen": "Few-zen"}, lines=[line, line]
        )
        audio, beats = narrate(script, Voice())
        self.assertEqual(spoken, ["At Few-zen."] * 2)
        self.assertEqual(len(audio) % (rate // FPS), 0)
        self.assertAlmostEqual(beats[1]["reply"] - beats[0]["end"], 0.18)
        self.assertEqual(beats[1]["phones"], [["p", 0.12]])
        self.assertTrue((audio[: int(0.33 * rate)] == 0).all())
        with self.assertRaises(ValueError):
            validate(dict(script, lines=[dict(line, services=["made-up"])]))

    def test_contact_pass_respects_every_other_control(self):
        source = np.zeros((1, 21, 3), "f")
        poses = np.zeros((14, 21, 3), "f")
        poses[:, 19, 1] = 0.015
        for sound in "pbm":
            fixed = contact_pass(source, poses, [(sound, 0.52)])
            self.assertLess(fixed[5, 19, 1], poses[5, 19, 1])
            self.assertGreater(fixed[5, 20, 1], 0)
            np.testing.assert_array_equal(fixed[:, :19], poses[:, :19])
            np.testing.assert_array_equal(fixed[:, :, [0, 2]], poses[:, :, [0, 2]])
            np.testing.assert_array_equal(fixed[8:], poses[8:])
        np.testing.assert_array_equal(contact_pass(source, poses, [("v", 0.52)]), poses)
        poses[5, 19, 1] = 0
        np.testing.assert_array_equal(contact_pass(source, poses, [("m", 0.52)]), poses)

    def test_only_requested_camera_is_composed(self):
        from pathlib import Path
        from tempfile import TemporaryDirectory
        from film import export

        with TemporaryDirectory() as tmp:
            folder = Path(tmp)
            (folder / "timing.json").write_text("[]")
            for camera, expected in [
                ("fixed", ["presenter.mp4"]),
                ("edited", ["film.mp4"]),
                ("both", ["presenter.mp4", "film.mp4"]),
            ]:
                with (
                    patch("film.Edit") as edited,
                    patch("film.Bust") as fixed,
                    patch("film.write_video") as writer,
                ):
                    export(folder, "business", None, [], camera=camera, encoder="hardware")
                    self.assertEqual([c.args[0].name for c in writer.call_args_list], expected)
                    self.assertEqual(fixed.called, camera != "edited")
                    self.assertEqual(edited.called, camera != "fixed")
                    self.assertTrue(all(c.kwargs["encoder"] == "hardware" for c in writer.call_args_list))

    def test_camera_cuts_only_between_beats(self):
        cues = ["question", "explain", "assure", "example"]
        beats = [
            dict(reply=5 * i + 0.2, end=5 * i + 4.8, cue=c) for i, c in enumerate(cues)
        ]
        self.assertEqual(
            shot_changes(beats), [(0, True), (150, False), (300, True), (450, False)]
        )
        self.assertEqual(shot_changes(beats[:1]), [(0, True)])


if __name__ == "__main__":
    unittest.main()
