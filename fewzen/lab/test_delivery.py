import unittest
from unittest.mock import Mock, patch
from greeting_check import matches, greeting
import numpy as np
from delivery import pauses, score
from matthew import Matthew, ming_text, speech_settings


class DeliveryTests(unittest.TestCase):
    def test_timing(self):
        phrase = np.sin(np.arange(24000) * 0.04).astype("f") * 0.3
        wave = np.concatenate([phrase, np.zeros(9600), phrase])
        self.assertEqual(pauses(wave), [1.2])
        self.assertGreater(score(wave, "This is just a simple test.", "conversational"),
                           score(np.pad(wave, (0, 96000)), "This is just a simple test.", "conversational"))

    def test_only_tuned_ming(self):
        self.assertEqual(speech_settings(None)["generator"], "ming-tuned")
        self.assertEqual(ming_text("And, um... yeah"), "And [Uhm] yeah")
        self.assertEqual(ming_text("So, um… why?"), "So [Uhm] why?")
        self.assertEqual(ming_text("Um, someone said summer."), "[Uhm], someone said summer.")
        for other in ("classic", "omnivoice", "voxcpm2", "ming", "chatterbox", "fish", "step"):
            with self.assertRaisesRegex(ValueError, "Ming"):
                Matthew(speech={"generator": other})

    def test_only_selected_take_is_aligned(self):
        engine = Matthew.__new__(Matthew)
        engine.generator = "ming-tuned"
        engine.language = "en"
        engine.speech = dict(delivery="conversational", takes=3)
        engine.clock_version = "ctc-en-1"
        engine.clock = Mock()
        engine.clock.measure.return_value = [["a", 1]]
        phrase = np.ones(24000, "f") * 0.1
        engine.take = Mock(side_effect=[np.tile(phrase, 5), ValueError("truncated"), phrase])
        chosen, _ = engine.speak("Three simple words", "matthew", 1, seed=2**32-1)
        self.assertEqual(len(chosen), 24000)
        self.assertEqual(engine.selection["seed"], 209457)
        engine.clock.measure.assert_called_once()

    def test_recognised_greeting(self):
        self.assertTrue(greeting("“Hi Paul, it’s Matt.”"))
        self.assertFalse(greeting("High performance teams"))
        self.assertFalse(greeting("Hello!"))
        self.assertTrue(matches("Hi Christian", "Hi, Kristian. It’s Matt."))
        self.assertFalse(matches("Hi Paul", "After all, it’s Matt."))
        self.assertFalse(matches("Hi Christian", "By Christian, it's Matt."))
        self.assertFalse(matches("Hi Paul", "Hi Pete"))
        self.assertFalse(matches("Hi Paul", ""))

    def greeting_engine(self):
        engine = Matthew.__new__(Matthew)
        engine.generator = "ming-tuned"
        engine.language = "en"
        engine.speech = dict(delivery="conversational", takes=1)
        engine.clock_version = "ctc-en-1"
        engine.clock = Mock()
        engine.clock.measure.return_value = [["h", 0.1]]
        engine.take = Mock(return_value=np.ones(24000, "f") * 0.1)
        return engine

    @patch("greeting_check.verify", side_effect=[False, True])
    def test_garbled_greeting_retries_before_alignment(self, verify):
        engine = self.greeting_engine()
        wave, _ = engine.speak("Hi Paul", "matthew", 1, seed=418)
        self.assertEqual(engine.selection["rejectedGreetings"], [418])
        self.assertEqual(engine.selection["seed"], 405)
        self.assertTrue(engine.selection["greetingVerified"])
        self.assertIs(verify.call_args.args[1], wave)
        engine.clock.measure.assert_called_once()

    @patch("greeting_check.verify", return_value=False)
    def test_failed_check_never_renders_bad_greeting(self, verify):
        engine = self.greeting_engine()
        with self.assertRaisesRegex(ValueError, "verify the greeting"):
            engine.speak("Hi Paul", "matthew", 1, seed=405)
        self.assertEqual(verify.call_count, 3)
        self.assertEqual(len({c.args[1] for c in engine.take.call_args_list}), 3)
        engine.clock.measure.assert_not_called()
