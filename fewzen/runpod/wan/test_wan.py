"""Offline checks for directed takes. No GPU or service credentials needed."""

from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from finish import positions
from graph import graph
from render import check_take, render


def recipe(**changes):
    return dict(
        dict(
            image="reference",
            audio="voice",
            name="clip",
            length=77,
            prompts=["Quiet delivery"],
            seed=77,
            width=960,
            height=544,
            steps=5,
        ),
        **changes,
    )


class TakeTests(unittest.TestCase):
    @patch("render.subprocess.check_output")
    def test_rejects_black_frames_even_beyond_a_good_opening(self, decode):
        visible = bytes([0, 0, 90, 155]) * 144
        decode.return_value = visible * 3
        check_take(Path("ok.mp4"))
        decode.return_value = visible + bytes(576) + visible
        with self.assertRaisesRegex(RuntimeError, "black frame at index 1"):
            check_take(Path("failed.mp4"))
        for data in (b"", visible[:-1]):
            decode.return_value = data
            with self.assertRaisesRegex(RuntimeError, "complete video frames"):
                check_take(Path("empty.mp4"))

    def test_single(self):
        g = graph(**recipe())
        data = {v["class_type"]: v["inputs"] for v in g.values()}
        self.assertEqual(data["LoadImage"]["image"], "reference.jpg")
        self.assertEqual(data["LoadAudio"]["audio"], "voice.wav")
        self.assertNotIn("WanSoundImageToVideoExtend", data)
        self.assertEqual(data["ImageFromBatch"]["length"], 77)
        self.assertEqual(data["ImageFromBatch"]["batch_index"], 3)

    def test_extend(self):
        g = graph(**recipe(prompts=["Ask", "Answer", "Settle"]))

        def rows(kind):
            return [(k, v["inputs"]) for k, v in g.items() if v["class_type"] == kind]

        start = rows("WanSoundImageToVideo")[0][1]
        second, third = rows("WanSoundImageToVideoExtend")
        samplers = rows("KSampler")
        self.assertEqual(second[1]["video_latent"], [samplers[0][0], 0])
        self.assertEqual(third[1]["video_latent"], [rows("LatentConcat")[0][0], 0])
        self.assertEqual([s[1]["seed"] for s in samplers], [77, 78, 79])
        for _, extended in [second, third]:
            for field in ("ref_image", "audio_encoder_output"):
                self.assertEqual(start[field], extended[field])
        self.assertEqual(rows("ImageFromBatch")[0][1]["length"], 237)
        self.assertEqual(len(rows("VAEDecode")), 1)

    def test_invalid(self):
        for arg in [
            dict(name="../job"),
            dict(image="/tmp"),
            dict(prompts=[]),
            dict(prompts="hey"),
            dict(prompts=[" "]),
            dict(prompts=["a"] * 4),
            dict(length=76),
            dict(width=961),
            dict(height=544.0),
            dict(steps=3),
            dict(seed=-1),
        ]:
            with self.subTest(arg=arg), self.assertRaises(ValueError):
                graph(**recipe(**arg))

    @patch("render.request")
    def test_preserves_existing_output(self, request):
        with TemporaryDirectory() as tmp:
            (Path(tmp) / "clip.mp4").touch()
            with self.assertRaises(FileExistsError):
                render(recipe(), Path(tmp))
        request.assert_not_called()

    @patch("render.request")
    @patch("render.Path.is_file", return_value=True)
    @patch("render.subprocess.check_output", return_value=b"5.000")
    def test_no_truncated_audio(self, probe, is_file, request):
        with self.assertRaises(ValueError):
            render(recipe(), Path("output"))
        request.assert_not_called()

    def test_frame_clock(self):
        samples = list(positions(152))
        self.assertEqual(len(samples), 285)
        self.assertEqual(samples[15], (8, 0))
        self.assertEqual(samples[-1], (151, 0))
        for k, (left, fraction) in enumerate(samples):
            self.assertAlmostEqual(left + fraction, min(151, k * 16 / 30))


if __name__ == "__main__":
    unittest.main()
