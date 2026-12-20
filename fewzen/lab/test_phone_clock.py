"""Offline tests for the direct 3D speech clock."""

import unittest
from phone_clock import boundaries
from matthew import Matthew
from unittest.mock import Mock
import numpy as np


class ClockTest(unittest.TestCase):
    def test_units_and_pauses(self):
        self.assertEqual(boundaries([41, 41], 0.05), [])
        points = boundaries([41, 23, 23, 41, 5] + [41] * 16 + [33] + [41] * 7, 0.6)
        self.assertEqual("".join(p for p, _ in points), " maɪ θ ")
        self.assertEqual(points[-1][1], 0.6)
        ends = [end for _, end in points]
        self.assertEqual(sorted(ends), ends)

    def test_direct_path_preserves_waveform_and_skips_guide(self):
        engine = Matthew.__new__(Matthew)
        engine.generator = "ming-tuned"
        engine.language = "en"
        engine.speech = dict(delivery="conversational", takes=1)
        engine.take = Mock(return_value=np.ones(24000, "f"))
        engine.clock_version = "ctc-en-1"
        engine.clock = Mock()
        engine.say = Mock(return_value=np.ones(24000, "f"))
        engine.clock.measure.return_value = [["m", 0.12], ["i", 1]]
        wave, phones = engine.speak("Me", "matthew", 1)
        self.assertTrue(engine.direct_timing)
        self.assertIs(wave, engine.say.return_value)
        self.assertEqual(phones, engine.clock.measure.return_value)
