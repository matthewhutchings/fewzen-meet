# Matthew 3D motion lab

Open [the local lab](http://127.0.0.1:8792/) on the Mac Studio. It binds only to loopback because it serves the personal portrait textures. It is independent of the LAN generation queue. **Play** compares the fixed-camera reference and the 3D render on a single narration clock. Use **Orbit** for a full camera rotation, **Head angle** to turn the head relative to the shoulders, and **Inspect mesh** to examine shape without the textures. **Restart** centres both controls. **Blink** previews a blink without changing the selected expression or audio position. **HQ** raises the drawing buffer from 1280 × 720 to 2560 × 1440. Both modes use the same ear and hair geometry. **Export animated GLB** includes geometry, embedded portrait textures, morph targets and motion for the selected take. Keep that file private. The GLB does not carry voice audio.

**Speak live** sends one short English sentence to the local Matthew model. Output streams directly into Web Audio. The cold model can take several seconds to initialise and unloads after five minutes idle. Live playback analyses the scheduled audio in 10 ms blocks. It combines acoustic features with local HeadAudio predictions on the playback clock. The live model estimates speech shapes, including lip closures and tongue contact. It has no exact phoneme timestamps. Recorded playback combines phoneme timing with an envelope from the narration. Stop interrupts playback locally. An in-progress synthesis may finish before the next line can be submitted. No meeting is joined and no microphone is recorded.

## Live delivery requirement

Use the custom Matthew 3D rig at 1920 × 1080, 16:9, 30 fps for website and meeting video. This is a production requirement. The lab quality buttons, offline MP4 results and legacy meeting camera are separate paths.

For a streamed session, render at native resolution and check the decoded video at the receiving end. Report startup separately from steady state. Log frame dimensions, decoded frame rate, dropped frames and freezes. Flag any reduced resolution or cadence as degraded. Verify a real remote call with speech and interruptions before claiming platform support. A local WebRTC loopback cannot establish the quality delivered by a conferencing service.

## Run from the meetings directory

The existing local Python environments, MediaPipe face task, all five numbered PNGs in morematthew, the local Matthew weights and voice reference and a completed audio or film take are required. npm installs Three.js and the Chrome test runner. The measurements and outputs are private local files under .fewzen-avatar/three-test.

```sh
npm ci --prefix fewzen/three
.fewzen-avatar/lab/measure/bin/python fewzen/three/measure.py
node fewzen/three/server.mjs
```

## Inspecting the hair

Select **3D only** and **Inspect hair** to hide the photographs, cards and earlier flyaway ribbons. Rotate **Orbit** to examine the new tapered strands over the untextured head. Use **Head angle** to move the head and **Play** or **Smile** to see the facial roots follow the skin. The **Hair** selector is independent of the **HQ** resolution control.

| Geometry | Live (default) | Cinematic |
| --- | ---: | ---: |
| Scalp and nape | 9,000 | 40,000 |
| Eyebrows, both sides | 520 | 1,120 |
| Beard and moustache | 3,400 | 9,000 |
| Fine facial hair | 1,400 | 5,200 |

Each new strand has a triangular cross-section and a tapered tip. Cinematic adds a second layer and directional shadow mapping in the browser. Scalp tip sway follows filtered head rotation. Brow and beard roots inherit the surrounding facial triangle's morph weights. The textured base still provides colour and underlying density. The groom is estimated from the supplied views. It has no individual collision simulation.

**Export animated GLB** uses the selected density. Both models include the geometry and animation. Shadow maps depend on the viewer. From `fewzen/three`, run `node bench.mjs --hq --movie --playback-only` for Live or `node bench.mjs --hq --movie --cinematic --export` for Cinematic. Use `node bench.mjs --quick --hq --cinematic --hair-tour` for the side-by-side rotation with texture inspection.

## Muscle inspection

Select **3D only** and **Muscles**, then play the take or use **Blink**, **Smile** and **Head angle**. The coloured bundles track the moving landmarks and show the strength of each contraction from rust at rest to amber at full activation. The display sits just above the skin so the attachments are visible. Select **Muscles** again to see the resulting skin motion.

The rig approximates paired muscles with curved paths and local skin deformation. The cheek, jaw, chin, upper lip and circular muscles around the mouth and eyes respond to the existing speech and expression controls. The forehead display follows the existing brow controls. Neck rotation and tilt recruit the two sternocleidomastoids separately. Speech and tongue motion drive the platysma and the region under the chin. These are estimated animation controls, with no measured muscle activity or tissue physics. The GLB includes the skin targets and their animation. The coloured inspection geometry stays in the lab.

For the default take, run `node bench.mjs --quick --muscles` from this directory to render the textured and muscle views together.

The optional generated reference `morematthew/face-macro.png` is registered separately to 468 landmarks by `measure.py`. Its fine luminance detail is baked into the facial texture with a softer transition at the hairline and jaw. The original views supply skin colour and geometry. The corneas use their own crop from the macro. Without this file, rerun measurement and export to return to the original textures. Run `node bench.mjs --quick --hq --face-detail` in `fewzen/three` to check seven expressions and angles.

The geometry is fitted specifically to this set of 1122 × 1402 portraits. The neutral view establishes the frontal coordinates. Two angled views refine depth by least squares relative to a landmark prior. The mouth and smile targets use the other two registered expressions. The cranium, neck and shoulders use fitted sections. Four rotation targets follow the head pivot and four additional controls deform the soft tissue. The upper neck turns with the skull and the influence fades towards the ribbed collar. The rear portrait supplies the colour and hairline for the back of the skull and nape. Their depth remains estimated. Both ear outlines follow their corresponding angled portrait. Each ear has a sculpted bowl, rim, cartilage and lobe, with a separate texture region for the reverse. Hair combines a textured crown, layered curved hair cards and fine free strands. Where the rear camera cannot see, the hair also uses overlapping samples from the short hair in portrait 5. The upper and lower lids follow the curved eye. The upper lid has a modelled fold and rolled edge, with 78 individually tapered lash ribbons per eye. The upper lids use a 2172 × 724 generated macro reference based on the neutral portrait in `morematthew/closed-lids.png`. The UV coordinates follow the lash roots. The lower lids and fallback upper lids sample skin below the eyes. Use `node bench.mjs --quick --hq --eye-detail` for 24 close-ups rendered directly with the 3D camera at 60 Hz around the second blink. Blink timing and gaze are scripted. The exported animation samples the rig at 60 Hz. The photographs contain baked lighting, so larger rotations expose texture stretching near the ears, hair and jaw. This prototype is intended for near-frontal conversations.

## Speech rig

Recorded smiles relax at the mouth before the cheeks. Thinking and looking poses ease back during long lines. Recorded and streamed speech trigger a small nod and brow lifts on voiced accents, with separate controls for the inner ridge, each arch and the inward pull. Recorded questions also lift the brows near the end of the line. The brow geometry stays anchored at the eye margins.

The mandible turns around an axis below the ears. It moves through short closures while the lips meet independently for p, b and m. Rounding, lip tuck, spreading and tongue elevation overlap adjacent phonemes. Upper teeth stay fixed to the skull. The lower teeth follow the jaw. The tongue has separate controls for tip lift, extension, dorsum height and the central groove. Timed dental fricatives bring the tip between the incisors. For l, t, d and n, the tip rises behind them. In live speech, isolated consonant predictions are suppressed. Sustained TH predictions permit tongue extension when there is space between the lips. These surfaces use the speaking portrait. They approximate the unseen anatomy.

Use `node bench.mjs --quick --hq --speech --tongue --movie` from this directory for the recorded example and close-up frames. `node bench.mjs --hq` tests full playback and four streamed lines and exports the animated GLB. Run `npm test` after the export to check motion and timing.

## Mouth study

Open [the mouth close-up](http://127.0.0.1:8792/#mouth). The study uses the local test take if present. Play at normal, half or quarter speed. Hold a sound to freeze its mouth pose and rotate the head with the existing angle control. Play releases the hold. **Speak live** always uses streaming analysis. The playback selector compares recorded audio on a shared clock.

- **Timed speech** uses the shot's stored timings. New English 3D films use [Wav2Vec2 TIMIT](https://huggingface.co/proclivitystudios/vitouphy-wav2vec2-xls-r-300m-timit-phoneme-ONNX) on the final paced audio when installed by `bash fewzen/lab/setup-matthew.sh`. This is phoneme recognition with estimated boundaries. Previously saved jobs retain their timings. Missing weights, empty predictions, other languages and legacy renderers use the original timing guide. Only Matthew's audio is delivered.
- **HeadAudio** uses the bundled MIT-licensed English processor and a separately installed model on the recording for comparison. Live speech feeds the same processor as audio arrives. Replaying the complete buffer can differ near chunk boundaries.
- **UniTalker blend** uses a baked local experiment, combining nine output channels with timed contact poses. It uses future audio context. It is disabled for takes without a sidecar and never required by the queue or browser stream. The [DLP3D model](https://github.com/dlp3d-ai/audio2face) was evaluated locally. The ONNX file is outside the repository. Check separate weight rights before product distribution.

To benchmark an authorised local copy of `unitalker_v0.4.0_base.onnx`, run the following from the repository root on a short test take containing narration.wav. It writes or replaces unitalker.json in that folder. Restart the lab or reload to see the blend. Add `--coreml` to compare mixed Core ML and CPU execution.

```sh
.fewzen-avatar/lab/venv/bin/python fewzen/three/bench-mouth.py .fewzen-avatar/three-test/mouth-v2/new .fewzen-avatar/three-test/mouth-v2/uni.onnx
```

The dental arches use ten separate crown surfaces per arch, batched together. The cavity, gum and palate shading, tongue movement and dental contacts are approximations. This rig has no physical collision solver or measured dental scan. The browser's dynamic enamel lighting is baked as a static material in GLB exports.

## Additional views

The local server loads five optional PNGs from `morematthew` on startup. Only the specific files registered in `server.mjs` are exposed at `/detail-*.png`. The `/details` manifest lists the registered views. Restart the lab after adding files.

| File | Use |
| --- | --- |
| Centered rear view of tousled hair.png | Crown, nape, back of the ears, neck and collar |
| Photorealistic Close-Up of a Male Ear.png | Ear and surrounding hair on the positive X side |
| Photorealistic right ear close-up.png | Opposite ear and surrounding hair |
| Screenshot 2026-12-19 at 02.05.21.png | Front hair detail |
| Screenshot 2026-12-19 at 02.05.30.png | Swept hair above the temple |

These projections are calibrated for the supplied crops. Keep the images and exported GLB private. The five original numbered portraits remain the basis for geometry and expressions.

## Repeat the tests

```sh
cd fewzen/three
npm test
npm run bench -- --quick --hq --eyes
npm run bench -- --angles --movie
npm run bench -- --quick --movie --turntable
npm run bench -- --quick --review --movie --orbit
npm run bench -- --hq --review --movie --orbit --playback-only
npm run bench -- --quick --hq --neck --neck-motion --movie
```

The neck test captures both 50° turns, the nape and views under the chin. Its motion movie shows a front view, then a rear view, each with a 48° turn in both directions. The review captures 12 azimuths and three elevated or low views. The orbit movie holds a neutral pose for 360 frames at one degree per frame.

The benchmark requires Chrome, FFmpeg and the original business-1HjKcF take. It runs locally with audio output muted. The ordinary movie and turntable are rendered offline at 30 fps. The separate real-time test measures browser animation-frame intervals at the selected resolution during one playback with the avatar alone and one with the recorded film as well. Clock difference compares video and narration playback times. It does not measure perceived lip sync. Live tests report time from a typed request to scheduling the first audio buffer above the silence threshold. They exclude microphone, transcription, model reply generation, speaker output latency and Google Meet transport. Output is in benchmark.json.

## Fewzen homepage intro

From `fewzen/three`, run `node intro.mjs --preview` for ten stills, then `node intro.mjs` to render the 1080p film with embedded English subtitles. Run `node intro-web.mjs` after encoding to package the local player, poster, transcript, captions and film. Open `.fewzen-avatar/three-test/fewzen-intro/index.html` from the project root to review.

The graphics are timed to the local homepage take in `.fewzen-avatar/films/business-teh3Sw`. Keep its narration, timing, web player and subtitles together. The renderer uses Chrome with Metal, FFmpeg and the current cinematic groom. Packaging also requires zip and the matching Matthew homepage transcript.

## Long-form rendering

Use the [generation queue](../generation/README.md#long-form-3d) for a full job. For a standalone benchmark from the repository root, use a separate working directory containing a 24 kHz narration.wav and matching timing.json from a Matthew job. Run `node fewzen/three/long.mjs /absolute/path/to/working-directory standard`. Choose preview, standard, cinematic or 4k. This replaces film.mp4 only after frame count and track durations pass verification.

Each segment renders 900 frames at most. The speech analyser reads a 34-second slice with overlap, while pose and camera animation stay on the global clock. The browser uses WebCodecs with hardware H.264, verifies timestamps, and transfers compressed video in blocks up to 4 MiB. FFmpeg copies the joined H.264 stream and encodes audio once. Logs report completed frames, effective render fps, ETA and the Node process RSS in MiB. Node RSS excludes Chrome and the hardware encoder.

The CLI keeps intermediate streams in a hidden .video-* directory for resuming with the same arguments. It verifies segment hashes before reuse. The queue removes intermediates after the video stage succeeds. Keep the inputs and model assets unchanged during a run. To benchmark a cold run, use a new working directory.

## Expressive motion

Recorded 3D rendering uses `performance.mjs` to plan line gestures, posture, glances, breaths and blinks on the absolute film clock. The local autocorrelation estimator follows pitch at 40 ms intervals. It combines pitch changes with voiced energy and attack strength to place eyebrow and chin accents. Local maxima are computed inside the existing two-second overlaps so they can be reconstructed without earlier segments. Live playback uses available voiced attacks and estimates phrase duration from the supplied text.

The portrait maps the resulting motion to the existing neck and face rig plus asymmetric inner-brow, cheek and dimple targets, chin raise, nose flare, chest and shoulder displacement. Controls are procedural and calibrated for Matthew. They do not import a complete ARKit rig. See the [queue controls](../generation/README.md#3d-performance).

## Local performance references

Use a single-speaker video you have permission to use. From the repository root with the local measurement environment installed (MediaPipe, OpenCV, NumPy and the face landmarker at `.fewzen-avatar/lab/face.task`), run

```sh
.fewzen-avatar/lab/measure/bin/python fewzen/three/import_motion.py /path/to/take.mp4 calm-turn
```

Restart the generation service when idle and choose **Calm Turn** in **Movement reference** or send `"motionClip": "calm-turn"` inside `performance`. Supply a new lowercase name for each import. The first 60 seconds yield a local 30 Hz track of three relative head angles and two brow signals under `.fewzen-avatar/three-test/gestures/`. Source pixels and audio stay out of the track. Short references fade out and repeat with a gap on the global timeline. Speech still drives articulation.

Posture affects the upper torso. The experimental video hand rig covers wrists, fingers and forearms in the portrait crop. Full-body poses and animated hand export to GLB are outside its scope.
