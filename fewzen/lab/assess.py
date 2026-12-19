"""Score intelligibility and measure lip landmarks on actual rendered video frames."""

import json, re, subprocess, wave
from pathlib import Path
import cv2
import numpy as np
import mediapipe as mp
from faster_whisper import WhisperModel

lab = Path(__file__).resolve().parents[2] / ".fewzen-avatar/lab"
report = json.loads((lab / "results.json").read_text())


def words(text):
    return re.findall(r"[a-z]+", text.lower().replace("5", "five"))


def edits(ref, hyp):
    row = list(range(len(hyp) + 1))
    for x in ref:
        new = [row[0] + 1]
        for i, y in enumerate(hyp):
            new.append(min(new[-1] + 1, row[i + 1] + 1, row[i] + int(x != y)))
        row = new
    return row[-1]


def wav(name, i):
    return lab / f"samples/{name}-{i}.wav"


def evaluate_words():
    model = WhisperModel(
        str(lab.parent / "whisper"),
        device="cpu",
        compute_type="int8",
        cpu_threads=5,
        local_files_only=True,
    )
    for r in report["results"]:
        errors = total = 0
        for i, text in enumerate(report["texts"]):
            segments, _ = model.transcribe(
                str(wav(r["key"], i)), language="en", beam_size=3, temperature=0
            )
            heard = " ".join(s.text.strip() for s in segments)
            r["trials"][i]["heard"] = heard
            errors += edits(words(text), words(heard))
            total += len(words(text))
        r["errors"], r["words"] = errors, total
        print(r["key"], errors, total, flush=True)
    (lab / "results.json").write_text(json.dumps(report))


fps = 30


def weights(phones, path, method):
    script = """const {speechPose,speechLevel}=require('./fewzen/lab/motion.js')
    const {pcm,phones,method}=JSON.parse(require('fs').readFileSync(0,'utf8'))
    const samples=new Int16Array(Uint8Array.from(Buffer.from(pcm,'base64')).buffer)
    const data=Float32Array.from(samples,n=>n/32768)
    console.log(JSON.stringify(Array.from({length:Math.ceil(samples.length/800)},(_,i)=>
      speechPose(i/30,phones,speechLevel(data,i/30,24000),method))))"""
    import base64

    with wave.open(str(path)) as f:
        pcm = base64.b64encode(f.readframes(f.getnframes())).decode()
    return json.loads(
        subprocess.check_output(
            ["node", "-e", script],
            input=json.dumps(dict(pcm=pcm, phones=phones, method=method)).encode(),
        )
    )


def render(name, voice, index, method, detector):
    path = wav(voice, index)
    dest = lab / f"{name}-{voice}-{index}-{method}.mp4"
    phones = next(r for r in report["results"] if r["key"] == voice)["trials"][index][
        "phones"
    ]
    frame = cv2.imread(str(lab / f"{name}-base.jpg"))
    atlas = cv2.imread(str(lab / f"{name}.jpg"))
    shapes = weights(phones, path, method)
    with subprocess.Popen(
        [
            "ffmpeg",
            "-loglevel",
            "error",
            "-y",
            "-f",
            "rawvideo",
            "-pix_fmt",
            "bgr24",
            "-s",
            "1024x576",
            "-r",
            str(fps),
            "-i",
            "-",
            "-i",
            str(path),
            "-c:v",
            "libx264",
            "-pix_fmt",
            "yuv420p",
            "-crf",
            "15",
            "-c:a",
            "aac",
            "-movflags",
            "+faststart",
            "-shortest",
            str(dest),
        ],
        stdin=subprocess.PIPE,
    ) as enc:
        for parts in shapes:
            tile = np.zeros((416, 352, 3), np.float32)
            for i, j, w in parts:
                tile += atlas[
                    i * 416 : (i + 1) * 416, j * 352 : (j + 1) * 352
                ] * np.float32(w)
            frame[:416, 336:688] = np.clip(tile, 0, 255)
            enc.stdin.write(frame.tobytes())
    assert enc.returncode == 0
    if detector is None:
        return
    cap = cv2.VideoCapture(str(dest))
    gaps = []
    while True:
        ok, image = cap.read()
        if not ok:
            break
        face = detector.detect(
            mp.Image(
                image_format=mp.ImageFormat.SRGB,
                data=cv2.cvtColor(image, cv2.COLOR_BGR2RGB),
            )
        ).face_landmarks
        if not face:
            raise RuntimeError("Missing face")
        pts = face[0]
        gaps.append(
            abs(pts[14].y - pts[13].y) * 576 / (abs(pts[291].x - pts[61].x) * 1024)
        )
    cap.release()
    # Evaluate centres of known bilabial closures and open vowels in the original timing track.
    onset = 0
    result = []
    for ph, end in phones:
        if ph in "mpbaɑæʌɐɛɒ" and end - onset > 0.032:
            idx = min(len(gaps) - 1, round((onset + end) * fps / 2))
            result.append((ph, gaps[idx]))
        onset = end
    return result


if __name__ == "__main__":
    evaluate_words()
    scores = {}
    with mp.tasks.vision.FaceLandmarker.create_from_model_path(
        str(lab / "face.task")
    ) as detector:
        for method in ["volume", "phonemes", "expressive"]:
            samples = []
            for i in range(3):
                samples.extend(render("business", "daniel", i, method, detector))
            shut = [v for p, v in samples if p in "mpb"]
            opened = [v for p, v in samples if p not in "mpb"]
            scores[method] = dict(
                closed=round(float(np.median(shut)) * 100, 2),
                opened=round(float(np.median(opened)) * 100, 2),
                nClosed=len(shut),
                nOpen=len(opened),
            )
            print(method, scores[method], flush=True)
    report["motion"] = scores
    (lab / "results.json").write_text(json.dumps(report))
    render("studio", "george", 1, "expressive", None)
    render("relaxed", "fable", 2, "expressive", None)
