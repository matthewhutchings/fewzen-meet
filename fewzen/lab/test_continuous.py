"""Regression tests for the private avatar's offline and interactive motion."""

import unittest

import numpy as np

from acting import dialogue, performance
from bust import displacement
from check_continuity import summarise
from continuous import resample
from live_scene import join_motion, listen
from torso import UpperBody
from performance import mouth_offsets


class MotionTests(unittest.TestCase):
    def test_rest_survives_silence_within_and_between_turns(self):
        track = performance(np.zeros(16000, "f"), [])
        signal = np.zeros_like(track.speech)
        signal[1:4] = [1, 0.5, 1]
        track.speech[:3] = 1
        for name, neutral in (
            ("business", 0.020),
            ("studio", 0.021),
            ("relaxed", 0.025),
        ):
            track.smile = np.zeros_like(signal)
            track.smile[4:6] = [0.5, 1]
            rest, voiced = mouth_offsets(name, signal, np.zeros_like(signal), track)
            np.testing.assert_allclose(
                rest[:6], [neutral, 0, neutral / 2, neutral, neutral / 2, 0]
            )
            np.testing.assert_allclose(voiced[:6], [0, 0.013, 0.0065, 0, 0, 0])

    def test_upper_face_residuals_do_not_drive_lip_articulation(self):
        from reactions import trajectory

        audio = np.zeros(640 * 181, "f")
        audio[16000:80000] = 0.2
        windows = [(0, 1, 5, 0.7)]
        baseline = performance(audio, windows, upper_body=True)
        enhanced = performance(audio, windows, upper_body=True, reactions=True)
        lips = [6, 12, 14, 17, 19, 20]
        np.testing.assert_array_equal(
            baseline.expression[:, lips], enhanced.expression[:, lips]
        )
        np.testing.assert_array_equal(baseline.speech, enhanced.speech)
        self.assertGreater(np.ptp(enhanced.roll - baseline.roll), 0.2)
        self.assertGreater(np.ptp(enhanced.body[:, 3] - baseline.body[:, 3]), 0.02)
        self.assertTrue(np.isfinite(enhanced.expression).all())
        time = np.arange(456) / 25
        np.testing.assert_allclose(trajectory(time)[60:], trajectory(time[60:]))

    def test_pause_acknowledgement_is_short_and_resumes_between_packets(self):
        quiet = np.zeros(640 * 95, "f")

        def delta(phase, age):
            track = performance(quiet, [], upper_body=True)
            pitch = track.pitch.copy()
            listen(track, phase, age, onset=5)
            return track.pitch - pitch

        np.testing.assert_allclose(delta("listen", 0), 0)
        response = delta("ack", 0)
        self.assertLess(response.min(), -1.9)
        self.assertGreater(response.min(), delta("nod", 0).min())
        np.testing.assert_allclose(response[5:], delta("ack", 0.2)[:-5], atol=1e-6)
        np.testing.assert_allclose(response[35:], 0, atol=1e-6)

    def test_upper_body_tracks_are_independent_of_face_and_packet_length(self):
        quiet = np.zeros(640 * 160, dtype="f")
        full = performance(quiet, [], upper_body=True)
        self.assertEqual(full.body.shape, (160, 7))
        self.assertGreater(np.ptp(full.body[:, 5] - full.body[:, 6]), 0.15)
        after = performance(quiet[60 * 640 :], [], offset=60 / 25, upper_body=True)
        np.testing.assert_allclose(full.body[60:], after.body, atol=1e-6)
        spans = [(0, 1.7, 4.9, 1.0)]
        close = performance(quiet, spans)
        wide = performance(quiet, spans, upper_body=True)
        self.assertEqual(close.body.shape, (160, 4))
        for field in ("pitch", "yaw", "roll", "expression", "blink", "speech"):
            np.testing.assert_array_equal(getattr(close, field), getattr(wide, field))

    def test_articulated_arms_and_projection(self):
        u = np.arange(-110, 625, 5, dtype="f")
        v = np.arange(5, 705, 5, dtype="f")[:, None]
        for name in ("relaxed", "studio", "business"):
            rig = UpperBody(name, u, v)
            x, y = rig.inverse(np.zeros(7))
            self.assertEqual(x.dtype, np.float32)
            np.testing.assert_allclose(x, 0, atol=0.0002)
            np.testing.assert_allclose(y, 0, atol=0.0002)
            moved, _ = rig.project(np.array([0, 0, 0, 0, 0, 0.8, 0], float))
            self.assertLess(moved[-3, 24], -7)
            np.testing.assert_allclose(moved[:65], 0, atol=0.0002)
            np.testing.assert_allclose(moved[:, 75:], 0, atol=0.0002)
            track = performance(np.zeros(640 * 120, dtype="f"), [], upper_body=True)
            listen(track, "nod", 0)
            for pose in track.body[::10]:
                dx, dy = rig.inverse(pose)
                # Inverse mapping must stay ordered at the collar and armpits.
                self.assertGreater(np.diff(u - dx, axis=1).min(), 2)
                self.assertGreater(np.diff(v - dy, axis=0).min(), 2)

    def test_detail_changes_compare_the_same_turn_at_both_frame_rates(self):
        turns = [{"start": 0, "reply": 1.04, "end": 2.08}]
        for fps in (25, 30):
            t = np.arange(3 * fps) / fps
            sharpness = np.where((t >= 1.04) & (t < 2.08), 10, 40)
            rows = np.ones((len(t), 7))
            rows[:, 0] = sharpness
            rows[:, 4] = 8
            scores = summarise(rows, fps, turns)
            self.assertEqual(scores["stepsPct"], [75.0, 75.0])
            self.assertEqual(scores["listenSharpness"], 40)
            self.assertEqual(scores["speakSharpness"], 10)
            rows[:, 0] = 10
            self.assertEqual(summarise(rows, fps, turns)["medianSharpnessStepPct"], 0)

    def test_mixed_audio_only_moves_the_speakers_jaw(self):
        mix = np.ones(16000 * 9, dtype="f")
        voice, windows, phones = dialogue(
            mix,
            [
                {"start": 0, "reply": 2.5, "end": 4, "phones": [["p", 0.1]]},
                {"start": 5, "reply": 7.5},
            ],
        )
        self.assertTrue(mix.all())
        self.assertFalse(voice[:40000].any())
        self.assertTrue(voice[40000:64000].all())
        self.assertFalse(voice[64000:120000].any())
        self.assertIn(("p", 2.6), phones)
        track = performance(voice, windows)
        self.assertFalse(track.speech[110:180].any())
        self.assertGreater(np.ptp(track.yaw[110:180]), 1)
        self.assertGreater(np.ptp(track.body[110:180, 2]), 0.5)
        self.assertTrue(np.isfinite(track.expression).all())

    def test_bad_reply_windows_fail_before_rendering(self):
        for turns in (
            [],
            [{"start": -1, "reply": 0.3}],
            [{"start": 0, "reply": 1.1}],
            [{"start": 0, "reply": 0.2, "end": 0.8}, {"start": 0.5, "reply": 0.7}],
        ):
            with self.assertRaises(ValueError):
                dialogue(np.zeros(16000, dtype="f"), turns)

    def test_projection_and_retiming(self):
        y, x = np.mgrid[0:520:5, -40:550:5].astype("f")
        dx, dy = displacement(x, y, np.zeros(4, dtype="f"))
        np.testing.assert_allclose(dx, 0, atol=0.0001)
        np.testing.assert_allclose(dy, 0, atol=0.0001)
        dx, dy = displacement(x, y, np.array([1, 0.5, 1, 0.9], "f"))
        self.assertGreater(np.ptp(dy[-12]), 6)
        self.assertLess(np.abs(dy[-12:]).max(), 20)
        pos = np.arange(120) * (25 / 30)
        points = resample(np.array([0, 1, 0], dtype="f"), pos)
        self.assertTrue(np.all((points >= 0) & (points <= 1)))
        self.assertEqual(len(points), 120)

    def test_interrupt_continues_the_visible_pose(self):
        track = performance(np.zeros(640 * 31, dtype="f"), [], offset=14.4)
        listen(track, "think", 0)
        self.assertLess(track.expression[:, 11, 0].min(), -0.005)
        poses = np.zeros((31, 21, 3), "f")
        eyes = np.tile(np.array([1, 0, 0], "f"), (31, 1))
        anchor = [(a[0].copy(), np.zeros_like(a[0])) for a in (poses, eyes, track.body)]
        anchor[0][0][:] = 0.04
        anchor[0][1][:] = 0.001
        anchor[1][0][:] = [0.05, 0.7, 0.25]
        join_motion(anchor, poses, eyes, track.body, False)
        np.testing.assert_allclose(poses[0], 0.041)
        np.testing.assert_allclose(poses[10], 0)
        np.testing.assert_allclose(eyes.sum(axis=1), 1)
        np.testing.assert_allclose(eyes[0], anchor[1][0], atol=1e-7)


if __name__ == "__main__":
    unittest.main()
