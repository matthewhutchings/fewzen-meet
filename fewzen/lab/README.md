# Local voice and face comparison

Run `./Fewzen.command --lab` from the repository root. Try the same sentence with **Speak line** and change one setting at a time. For example, try “Maybe we can move Monday’s meeting back a bit.” Check for closed lips on M, P and B, natural pauses and expression that fits the sentence. Use **Start talking** for conversation. The voices are synthetic presets.

## Scripted films

For a persistent local queue, batch requests and downloads, see the [generation studio](../generation/README.md).

Use `--film` to make a private video outside a call. On this Mac, open `.fewzen-avatar/films/review.html` to watch the selected Business and Studio films. Choose **Edited** or **Fixed camera** at any point in the video. Select a line to hear it and check its supporting service entries. **Open MP4** opens the existing file.

Use `emotion` to set the tone for several lines. Choose `curiosity`, `concern`, `confidence`, `amusement` or `neutral`. Omit the field to carry the previous choice through a pause and the next sentence. The default is neutral. Changes blend over about three quarters of a second and the final pose eases back to neutral. Amusement adds a restrained smile. These controls affect the face, head and posture only. They leave the voice unchanged.

```json
[
  {"line": "Where do the notes go?", "cue": "question", "pace": 1, "pause": 650, "emotion": "curiosity"},
  {"line": "Who follows up?", "cue": "question", "pace": 1, "pause": 950, "expression": "thinking"},
  {"line": "You decide what gets sent.", "cue": "assure", "pace": 1, "pause": 950, "emotion": "confidence"}
]
```

Use `expression` for a single gesture over the current emotion. Add `"expression": "smile"`, `"thinking"` or `"looking"` to a line to direct its ending and the pause that follows. Allow about 900–1500 ms for the gesture to read. The eyes and head still move on neutral lines. The expression is separate from the spoken text and the delivery cue. For example,

```json
{"line": "Where does that promise go?", "cue": "question", "pace": 1, "pause": 1200, "expression": "thinking"}
```


For language codes, models and setup see [Generation languages](../generation/README.md#languages). Use the canonical codes in saved film scripts.

To render the Spanish Business film, run `./Fewzen.command --film .fewzen-avatar/matthew/business-es.json`. For Italian, use `.fewzen-avatar/matthew/business-it.json`. Supply translated lines and pronunciations with `"language": "it"` or `"language": "es"` and `"voice": "matthew"`. This uses the speaker embedding from the recording and language-specific phonemes for mouth timing. Omitting the language keeps the English default.

The script generator uses the local Ollama model `qwen3:8b`. With a fresh catalogue, the launcher reads the hidden key or uses `FEWZEN_MCP_KEY`. A dedicated client reads the Fewzen workspace guide and service library only. The local model receives the brief, service IDs, titles and selected descriptions. No client workspaces or prices are needed. Use the saved service list to work offline.

```sh
./Fewzen.command --film --brief "Show a service firm how to follow up after a sales call" --draft-only
./Fewzen.command --film --brief "Introduce our AI training to a small team" --from .fewzen-avatar/films/pilot/catalogue.json --draft-only
```

Read the printed `script.json`. Check the example and claims against the cited service descriptions. A valid service ID alone does not verify what a model writes. Edit the lines as needed. The script supports a pronunciation dictionary, a speed multiplier from 0.8 to 1.2 and pauses from 160 to 2400 milliseconds. Each line's cue can be `promise`, `question`, `explain`, `example`, `assure` or `invite`. Cues are separate from the narration. The scripts for both examples include the selected catalogue entries.

To listen first, preview at the faster setting, then make a full-detail render, substitute the path of your edited script in these commands.

```sh
script=.fewzen-avatar/matthew/business.json
./Fewzen.command --film "$script" --audio-only
./Fewzen.command --film "$script" --portrait studio --engine live
./Fewzen.command --film "$script" --portrait business --engine detail
```

Omit `--draft-only` on a brief to write and render in one run. Business and Detail are the defaults. You can also use `--portrait relaxed` and a local `--room path/to/office.jpg` for the edited version. Rendering an existing JSON script makes no MCP or Ollama request. The voice and neural portrait environments, trained stable mouth and pinned motion templates are required for full renders.

Each run creates a private directory inside `.fewzen-avatar/films/`. Keep `script.json` as the editable source. `narration.wav` contains the mastered voice, `timing.json` holds the spoken lines and phoneme timings, and `review.html` plays both 1080p30 versions. `film.mp4` cuts between camera framings during pauses. `presenter.mp4` uses the original room and a fixed camera. Both use the same AAC track and 512 px neural face frames. No on-screen text is burned in. The film launcher does not publish, send or join anything.

### Preferred film settings

This Mac uses Matthew’s synthetic voice, the restrained mouth and full-detail rendering. New briefs start with Business. The Studio and Business scripts remember their portraits.

```sh
./Fewzen.command --film .fewzen-avatar/matthew/studio.json --audio-only
./Fewzen.command --film .fewzen-avatar/matthew/studio.json
./Fewzen.command --film .fewzen-avatar/matthew/business.json
```

The launcher reads personal film defaults from the private file `.fewzen-avatar/film-settings.json`. Each saved script carries its own `voice`, `portrait`, `mouth` and `engine`. Command flags take precedence over the script, which takes precedence over the local defaults. The launcher saves changes to a new output script. An optional room photo still needs `--room` for each run. On a fresh install without local settings, the default voice is Fable. Live meetings use their existing settings.

The restrained mouth reduces extra rounding and jaw travel and softens the highlights on lips and lower teeth. The same lip contours guide both the dental and lip texture passes. Open `.fewzen-avatar/mouth-study/index.html` to inspect the full performances and `.fewzen-avatar/matthew/review.html` to hear the narration. Use `--mouth stable` only to reproduce the previous treatment.

### Matthew’s voice

Listen to the printed `narration.wav` before rendering. To try a different reading of one line, add or change the integer `"seed"` on that line in the script. The default is 217. Try 405 or 589. Keep the seed fixed when adjusting pauses or changing the camera. The local cache in `.fewzen-avatar/matthew/takes/` holds the dry audio for each take. A speed change preserves pitch. The renderer estimates the mouth timings by aligning a same-text phonetic guide to the new waveform. Always check names, pauses and final consonants by ear and eye.

The installed [Qwen3-TTS Base model](https://huggingface.co/mlx-community/Qwen3-TTS-12Hz-1.7B-Base-8bit) uses clip 013 and its transcript from `matthew-ai-voice-training-upload/` as a reference. Its weights stay unchanged. Use the recordings only for the speaker’s authorised purpose. Keep the originals, cache and outputs private. To reinstall the pinned public model on an Apple Silicon Mac with the speech environment already set up, run `bash fewzen/lab/setup-matthew.sh`. The model download is separate from synthesis, which runs offline. The scripts, samples and comparison pages above are private local files.

## Continuous camera and 1080p exports

Start with the neural lab and train the Stable mouth once using `./Fewzen.command --train-mouth` and `./Fewzen.command --train-restoration`. This Mac already has the weights.

```sh
./Fewzen.command --workspace --snapshot --body
./Fewzen.command --workspace "Business" --body
```

The first command uses this Mac's saved tasks. The second reads the named workspace with the read key entered at the hidden prompt. See [workspace setup](../../README.md#ask-about-a-fewzen-workspace). The private preview uses Relaxed at 1280 × 720, with 25 fps speech and variable listening cadence. Keep the tab visible. **Pause camera** suspends idle rendering between answers. **Stop** interrupts the reply. **Save reply as MP4** saves the most recent answer. This setting leaves the Meet camera unchanged.

Choose **Upper body · Study**, **Upper body · Warm room** or **Close-up** under **Framing** between replies. Changing framing preserves the conversation. The `--body` option starts wider and `--continuous` starts close. The wider view uses the original neckline and shoulders. A 3D surface models the rib cage, shoulders and upper arms below the portrait crop. The renderer estimates the unseen fabric from the original outfit. Hands stay outside the shot.

The upper-body camera adds small head rotations and upper-face motion from three verified LivePortrait trajectories. It removes their resting expressions and camera shifts. Local speech drives the jaw and lip controls. Cheeks and shoulders follow the emphasis of a phrase. In **Start talking**, a volume monitor on the open microphone can cue a small nod after a pause. It disconnects when recording stops. Background sounds can trigger a nod.

Keep one preview active for the fastest response. Kokoro renders a phrase while the next one is synthesised. The camera adjusts its starting buffer to the measured frame rate. A busy GPU can increase the wait or slow listening motion. **First phrase** measures voice synthesis only. **First frame** measures time from sending the question to seeing the first speaking frame.

Open `.fewzen-avatar/data-tests/review/rehearsal.html` on this Mac for the updated conversation. The side-by-side view holds the room and audio constant. The [study](../avatar/study.md) is a generated backdrop for Relaxed. To render with the earlier background, add `--room original`. Business and Studio keep their original rooms.

Use **Blind A/B** to compare the earlier and updated motion with random labels. Choose A, B, Tie or Neither for each feature. **Reveal versions** shows the mapping. **Save my choices** downloads the results as JSON. Without a download, reloading the page clears the choices. The five reply links play 720p clips directly from the browser test. These use the saved task snapshot and exclude live MCP latency.

On this Mac, open `.fewzen-avatar/data-tests/review/body.html` to switch between the two views at the same instant or compare the three outfits. To render the short sample in any outfit, run one of these commands.

```sh
./Fewzen.command --render business --body --engine detail
./Fewzen.command --render studio --body --engine detail
./Fewzen.command --render relaxed --body --engine detail
```

For a complete mixed conversation, pass the original audio or video and the times when the avatar should answer. For a recording of just the avatar's voice, omit `--turns`.

```sh
review=.fewzen-avatar/data-tests/review
./Fewzen.command --render relaxed "$review/Business-conversation.mp4" \
  --body --turns "$review/Business-turns.json" --engine detail
./Fewzen.command --render business path/to/speech.wav --continuous --room path/to/room.jpg
```

Each turn gives the start of the question and the start of the reply in seconds. An optional `end` sets the end of the reply, otherwise the next question or end of file sets it. Optional `frameDelay` gives the thinking time before the reply in milliseconds. Optional `phones` pairs each sound with its end time in seconds from the start of the reply. Only reply audio drives the mouth. Export keeps the full soundtrack and copies AAC directly.

```json
[
  {"start": 0, "reply": 4.08, "frameDelay": 1713},
  {"start": 8.8, "reply": 12.44}
]
```

Both engines render the whole scene at 1920 × 1080 and 30 fps, with a 512 × 512 neural face. Pose controls are interpolated before decoding. The default engine is faster. Use `--engine detail` for a slower offline comparison. Output goes to `.fewzen-avatar/lab/<portrait>-<recording>-<body|continuous>-<live|detail>.mp4`. The optional room photo is centre cropped to fill the frame.

With the local SyncNet weights installed, check 16:9 upper-body recordings from the project root.

```sh
review=.fewzen-avatar/data-tests/review
PYTHONPATH=fewzen/lab .fewzen-avatar/env/bin/python -m evaluation.dialogue \
  "$review/Business-turns.json" "$review/Business-upper-body.mp4" "$review/Business-study.mp4"
```

The report samples 25 frames per second. Each reply of at least 41 frames gets a SyncNet offset with 40 ms precision and two controls shifted by 200 ms. Lip contact checks need the optional phone timings. Eye and hair contrast, mouth width and brow travel are useful for comparing the same framing. They cannot measure naturalness or identity.

Open `.fewzen-avatar/data-tests/review/motion.html` locally to compare the original and continuous close-ups using the same soundtrack. Repeat the measurements from the repository root with the default Relaxed room and full 16:9 close-up videos. The measurement regions are calibrated for the close-up framing.

```sh
review=.fewzen-avatar/data-tests/review
.fewzen-avatar/env/bin/python fewzen/lab/check_continuity.py "$review/Business-turns.json" \
  "$review/Business-conversation.mp4" "$review/Business-continuous.mp4"
```

The check normalises both scenes to 1024 × 576, compares hair detail in 360 ms windows around each handoff, tracks shoulder and iris travel, checks shirt texture along the bottom and hashes the audio stream. Consistency can increase when an overly sharp still frame becomes softer. Review absolute detail during speech and listening as well as the percentage change. These checks cannot score realism, voice quality or lip sync.

## Rehearse with the new mouth

On this Mac the preferred voice is Kokoro Fable. The listening test saves each rating by voice and line in `.fewzen-avatar/lab/ratings.json`. The reveal shows saved scores. A fresh blind page hides earlier ratings. The visual comparison records separate scores for lips, teeth and tongue. Only the reviewer supplies those ratings.

On Apple Silicon, the launcher prepares the models once. Run a local rehearsal, or export a clean 1024 × 576 video with its original sound at 25 fps.

```sh
./Fewzen.command --lab business
./Fewzen.command --render business
./Fewzen.command --render studio path/to/recording.wav
./Fewzen.command --render relaxed path/to/recording.wav --engine detail
```

The live option uses [Ampixa](https://github.com/Ampixa/talkinghead) audio features, speech motion and distilled rendering with [LivePortrait](https://github.com/KlingAIResearch/LivePortrait) source analysis. Keep upstream licences and notices with the downloaded models. The CPU predicts speech motion, Metal moves the 3D face and Core ML shares decoding with the GPU. Adjacent frames share the influence of the landmarks. Each has its own 3D pose, eye state, deformation and rendered pixels. The detail engine uses the larger LivePortrait networks offline.

`oral.py` generates reusable upper and lower tooth surfaces and a tongue in `oral-v1.npz`. The MediaPipe landmark model locates the inner lip contour in each frame. The upper teeth follow the midface, the lower teeth follow the jaw and lip occlusion hides the interior on closure. Kokoro sound times give approximate cues for the tongue tip and dental consonants. They are refined using the audio. External WAVs and Aiden lack those cues, so they use the tracked opening and jaw alone. The three portraits share the same estimated dentition. The tongue is a simplified surface and some rapid contacts can still look synthetic.

Chrome waits for synthesized speech, then renders while playing back from a buffer sized for current throughput. Audio output time controls which frame appears. Interruption clears the pending playback. Long responses are split near a quiet point. Expect longer starts while loading a voice, switching portraits or running other GPU workloads. This renderer is local to practice and exports. The meeting extension still uses its earlier camera path.

## Detail during movement

Start with **Neural · stable detail** and try “Beth, could you move both calls to five thirty?” Watch the lip release during “both”, the teeth on “five” and the pause after “thirty”. Open **Compare lip stability and teeth** to see Restored on the left and Stable on the right. Listen at normal speed first, then check the close-up at half speed. These options affect lab playback and local files only.

```sh
./Fewzen.command --lab business --stable
./Fewzen.command --render business --stable
./Fewzen.command --render studio path/to/recording.wav --stable
```

**Adaptive** adjusts the 3D motion for P, B and M closures, TH and F/V contact, and adapts the mouth interior to the portrait lighting. **Restored** builds on Adaptive. It transfers fine texture from each original portrait to separate upper and lower lip surfaces and uses a small local filter to recover detail lost during rendering. Test all three portraits in the same lab. For exports, use `--driver-only` for the unmodified neural face, `--trained` for the original learned interior or `--adaptive` for the adjusted version. For existing FlashHead Pro output, `--refine --adaptive` can update the interior but cannot change the original 3D motion.

**Stable** uses the same fitted weights as `--restore`. It tracks each lip in both directions between consecutive frames, reusing brightness detail only where the same surface stays visible. The mouth interior always comes from the current frame. Tracking resets when a line starts or the face is lost. The upper teeth follow the midface more closely. For voices with sound timings, the jaw eases into and out of consonants while preserving lip closures. External WAVs without those timings still get the texture and tooth changes.

To reproduce training, first complete the lab setup and [fit the calibrated sheet](#trained-mouth). Run `./Fewzen.command --train-restoration` and restart the lab. Training uses 96 local high-detail poses from two separate lines and the reference sheet. Evaluation holds back some poses and tiles. Training loss measures recovery from simulated blur. It cannot establish whether the result looks human.

The portraits already contain useful lip detail. For a closer likeness without recording speech, useful additions would be sharp, front-facing photos in consistent light with lips closed, slightly open, showing teeth, rounded for OO, touching the upper teeth for F/V and showing the tongue for TH. These would need their own landmark calibration.

## Rehearse a chuckle

Open **Rehearse a chuckle** in the lab. The left side uses the Stable speech driver. The right side uses the same audio and Stable mouth with a dedicated laugh expression. Look for the corners rising before the first burst, the eyes narrowing, and a smile that relaxes after the sound. The demo plays only when clicked. It has no effect on conversation or Meet.

```sh
./Fewzen.command --render relaxed --laugh
./Fewzen.command --render studio path/to/short-chuckle.wav --laugh
```

Use one short laugh per file. The renderer treats the whole sound as one reaction and does not detect laughter within speech. The motion uses the installed [LivePortrait laugh template](https://github.com/KlingAIResearch/LivePortrait/blob/9b294b3d0536135442ea73cb01e6cb3ca7029dd3/assets/examples/driving/laugh.pkl). Audio drives the jaw and a smaller delayed head movement. The shoulders remain largely stationary. A personal audio recording can replace the sample without any video.

The demo is already prepared on this Mac. After setting up Stable elsewhere, run `bash fewzen/lab/chuckle.sh` and reload the lab. The first run downloads [jodybruchon's CC0 chuckle](https://freesound.org/people/jodybruchon/sounds/459455/) with a pinned checksum and adds a quiet lead-in and tail. Use `bash fewzen/lab/chuckle.sh --rerender` to rebuild all six clips.

## Measure the mouth with THEval

Run `./Fewzen.command --evaluate` after training. It reuses existing evaluation MP4s and makes missing ones. After changing the renderer or weights, use `./Fewzen.command --evaluate --rerender` to replace those 45 test clips. Open **Compare lip stability and teeth** in the lab and choose **See measurements**. The video shows three examples. The table measures every combination of three portraits, three Fable lines and five versions. CSVs, motion measurements and the local report live under `.fewzen-avatar/lab/mouth-model/theval/`.

The first run downloads a pinned [THEval](https://github.com/Newbyl/THEval) checkout, a separate Python environment and model weights. It requires Git, uv and FFmpeg. The Apple Silicon adapter decodes RGB frames through OpenCV and runs MUSIQ on Metal when available. Portraits, clips and audio stay on this Mac. Upstream code and model licences apply separately.

We use five raw measurements. Mouth quality estimates crop quality, lip and eyebrow dynamics measure variation, silent stability checks pauses and lip sync compares mouth opening with audio volume. If SyncNet is already installed locally, the report also checks the nine Stable clips for offsets at 40 ms resolution and repeats the check with ±200 ms shifts. [THEval's aggregate](https://github.com/Newbyl/THEval#metrics) compares all eight metrics with a real reference set. These results support comparison across local versions. They cannot provide a realism percentage or a leaderboard ranking.

The local tests track each encoded version independently because the jaw paths differ. They check fine contrast during the fastest quarter of lip movements, residual differences after motion compensation, changes in the lip gap larger than eight pixels per frame and closures around P/B/M. F/V detection looks for a small light patch under the upper lip during strong sound cues. Colour alone cannot identify correct dental anatomy. Check the paired video at pauses and consonants before choosing a version.

To check for texture leaking into the mouth, stale tracking across utterances and any change to the encoded audio, run the following after evaluation.

```sh
PYTHONPATH=fewzen/lab .fewzen-avatar/env/bin/python fewzen/lab/flashhead/check_stable.py
```

## Trained mouth

Run `./Fewzen.command --lab business --trained`, then press **Speak line**. Try “Please move the meeting to Thursday at five.” Watch the lips meet on P and M, the tip of the tongue on TH, and the lower lip touch the upper teeth on F. Switch between **Neural · trained mouth** and **Neural · live** with the same line. **Compare the trained mouth with the original** puts the original on the left and the experiment on the right. Use half speed to inspect tooth movement, then normal speed to judge the whole face.

The three portraits share a local model of the upper teeth, lower teeth and soft tissue. Each surface has a small neural network trained on the supplied PNG. A separate regression uses 32 annotated mouth poses to estimate how much of each row to reveal. The head guides the upper teeth and the jaw guides the lower row. The original animation supplies the lips. Tongue movement is estimated from the opening and available speech timings. The sheet cannot establish actual anatomy or how the speaker moves over time. The FlashHead Pro weights and Meet camera are unchanged.

The fitted model is already present on this Mac. To refit, run `./Fewzen.command --train-mouth` using the cached sheet, or pass the original 1298 × 1212 PNG as the argument. The annotations match that exact file, so a different image would require new coordinates. The ignored directory `.fewzen-avatar/lab/mouth-model/` holds the local sheet, model weights, fit report and precomputed surfaces for playback. Restart the lab after refitting.

Live and Detail exports accept `--trained`. For an existing Pro video use `--refine --trained` to make a new file with the original audio stream. The following commands use the lab samples and the original Business renders from the Pro comparison below.

```sh
lab=.fewzen-avatar/lab
./Fewzen.command --render business "$lab/samples/thursday.wav" "$lab/samples/fable-0.wav" --trained
./Fewzen.command --render studio "$lab/samples/thanks.wav" --trained
./Fewzen.command --render relaxed "$lab/samples/listen.wav" --trained
./Fewzen.command --refine --trained "$lab"/business-{thursday,fable-0}-flashhead.mp4
bash fewzen/lab/flashhead/review.sh
bash fewzen/lab/check_sync.sh "$lab"/*-trained.mp4
```

Open `trained-review.mp4` for Live, `trained-pro.mp4` for Pro or `trained-rehearsal.mp4` for the three full portraits. The Pro pass uses sound-specific tongue cues when the soundtrack matches a local sample with phoneme timings. Otherwise the jaw and head still guide the animation.

### Measurements on this M1 Max

Training took 9.62 seconds for 1,400 steps per surface on Metal. Six tiles were reserved for colour evaluation, including one closed mouth. All 32 were used for pose calibration. The table shows mean absolute colour error per channel on visible pixels, on a scale of 0 to 255. Some poses are near duplicates, so this tests reconstruction of this sheet only.

| Surface | Single mean colour | Trained model |
| --- | ---: | ---: |
| Upper teeth | 22.44 | 10.87 |
| Lower teeth | 15.88 | 11.45 |
| Soft tissue | 21.99 | 7.61 |

Chrome drew 387 of 387 frames over four lines with no scheduled audio gaps. First sound took 0.97–1.70 seconds. On 11 exports SyncNet estimated zero delay at 40 ms resolution. It recovered 21 of 22 deliberate shifts of 200 ms exactly and missed the other by one frame. Its feature distance increased on the two Business lines for both engines. Lower is better for this measure.

| Business line | Live original | Live trained | Pro original | Pro trained |
| --- | ---: | ---: | ---: | ---: |
| Friday | 9.95 | 10.62 | 7.29 | 8.57 |
| Thursday | 7.98 | 8.41 | 8.45 | 8.64 |

To verify occlusion, keep the matching original for each trained export and run `PYTHONPATH=fewzen/lab .fewzen-avatar/env/bin/python fewzen/lab/flashhead/check_mouth.py`. In the 11-clip check the layer left 271 closed-mouth frames untouched and all edits stayed inside the tracked lip edges before encoding. These checks measure timing and boundaries. Use the side-by-side ratings to assess realism.

## SoulX-FlashHead Pro

For an offline export on Apple Silicon, [SoulX-FlashHead Pro](https://github.com/Soul-AILab/SoulX-FlashHead) generates the face, teeth and mouth together from a still and audio. It infers the hidden mouth anatomy. No personal training footage is needed. The [Mac port](https://github.com/manmastersg/soulX-flashhead-local) runs in its own Python 3.11 environment with the [Pro weights and Wan VAE](https://huggingface.co/Soul-AILab/SoulX-FlashHead-1_3B#component-licenses) and [wav2vec2](https://huggingface.co/facebook/wav2vec2-base-960h). Allow about 7.3 GiB for the environment and weights in addition to the existing lab. The first run downloads dependencies and verifies the model files. Portraits and audio stay on the Mac.

After lab setup, try any of the following from the project root. Omitting the audio uses the Fable “Friday” sample.

```sh
./Fewzen.command --render business --engine flashhead
./Fewzen.command --render studio --engine flashhead
./Fewzen.command --render relaxed --engine flashhead
./Fewzen.command --render business path/to/recording.wav --engine flashhead
```

The output is `.fewzen-avatar/lab/<portrait>-<audio stem>-flashhead.mp4`. The 384 × 384 animated crop blends into the original 1024 × 576 scene. The model uses four denoising steps and a five-frame overlap between blocks. The Mac decoder combines temporal samples into channels for faster spatial convolutions. The original soundtrack plays at normal speed. On a 32 GB M1 Max the 98 frames of the “Thursday” example took 149 seconds including preparation after installation. The 25 fps playback rate is much faster than generation. Live practice and Meet keep their existing renderers.

To rebuild the local comparisons after rendering the three examples above, run

```sh
lab=.fewzen-avatar/lab
"$lab/venv/bin/python" fewzen/lab/meeting_samples.py
./Fewzen.command --render business "$lab/samples/fable-0.wav" "$lab/samples/thursday.wav"
./Fewzen.command --render business "$lab/samples/thursday.wav" --engine flashhead
bash fewzen/lab/flashhead/compare.sh
bash fewzen/lab/check_sync.sh "$lab"/business-{fable-0,thursday}-{performance,flashhead}.mp4
.fewzen-avatar/flash-env/bin/python fewzen/lab/flashhead/check.py
```

Open **Compare live animation with SoulX-FlashHead Pro** in a newly launched lab or play `flashhead-comparison.mp4` in the lab folder. Live is on the left and Pro on the right. Both use the same Fable audio. Rate only the features you can see. The optional `flashhead-portraits.mp4` shows Business, Studio and Relaxed left to right.

The first raw Pro render led the sound by one frame. The export holds the first image for one extra frame and trims the end to the original duration. SyncNet then measured zero frames of offset on all four Pro clips and recovered both 200 ms controls on each. The table compares SyncNet distance at zero offset. Lower distance indicates closer audio and visual features for that model. These values cannot establish how realistic the teeth or tongue look.

| Portrait and Fable line | Live distance | Pro distance | Pro render time |
| --- | ---: | ---: | ---: |
| Business · Friday | 9.95 | 7.29 | 194 s before the decoder change |
| Business · Thursday | 7.98 | 8.45 | 149 s |
| Studio · Friday | 9.89 | 8.25 | 95 s |
| Relaxed · Friday | 10.73 | 8.56 | 95 s |

## Compare voices and mouths

After setup, run these commands from the project root. Rendering the same file stem for the same portrait replaces that local output. The models and media stay under the Git-ignored `.fewzen-avatar/` directory.

```sh
umask 077
lab=.fewzen-avatar/lab
"$lab/venv/bin/python" fewzen/lab/meeting_samples.py
./Fewzen.command --render business "$lab/samples/thursday.wav" --previous-mouth
for portrait in business studio relaxed; do
  ./Fewzen.command --render "$portrait" "$lab"/samples/{thursday,fable-0,thanks,listen}.wav
done
bash fewzen/lab/fable_reel.sh
bash fewzen/lab/check_sync.sh "$lab"/{business,studio,relaxed}-{thursday,fable-0,thanks,listen}-performance.mp4
bash fewzen/lab/prepare_quality.sh mos
```

Open `fable-rehearsal.mp4` for the three portraits or `mouth-review.mp4` for the earlier version on the left and the revised version on the right. Both sides use one Fable recording. The local lab offers both clips after a page refresh. At normal speed, watch whether the words and expression feel natural together. At half speed, check whether the tongue moves briefly on “three”, whether the upper teeth meet the lip on “five”, and whether any teeth appear to slide or flash.

- [UTMOS22](https://huggingface.co/TigreGotico/utmos-onnx) estimates perceived speech quality from the sound. Use the optional score alongside blind human ratings. It can miss an unsuitable accent or cadence. Re-run after changing benchmark samples.
- [SyncNet](https://github.com/joonson/syncnet_python) estimates timing from the encoded face and sound, independently of the speech generator. The local check compares equal-length windows on a fixed crop and tests shifts of five frames in either direction. A best offset of zero has 40 ms resolution. These results cannot establish realism. Credit goes to J. S. Chung and A. Zisserman, *Out of time — automated lip sync in the wild*, ACCV Workshops, 2016.
- For an optional second neural mouth model, run `bash fewzen/lab/prepare_quality.sh muse`, then `"$lab/venv/bin/python" fewzen/lab/mouth.py business "$lab/samples/thursday.wav" --base performance`. This uses the [MLX port](https://github.com/xocialize/musetalk-mlx) of [MuseTalk 1.5](https://github.com/TMElyralab/MuseTalk) in a separate offline pass. It writes a file ending in `-mouth.mp4`. It softened the teeth on the initial comparison.

To measure browser playback after starting the lab, run `.fewzen-avatar/env/bin/python fewzen/lab/test_realtime.py http://127.0.0.1:PORT/#business` with the printed port. This exercises exact typed lines, interruption and portrait switches. It measures scheduled audio and canvas draw calls. It excludes transcription, conversation generation, speakers and Meet transport.

## Fable review on this M1 Max

The top blind rating for “Could we move the meeting to Friday?” was 5/5 for Fable. The automatic quality predictor scored the same sample 3.98/5. Aiden received 1/5 from the listener and 4.41/5 from the predictor. One listener rated one phrase. The mouth comparison has no human result until someone rates it.

| Check | Local observation |
| --- | --- |
| 4 lines × 3 portraits | 26.5–28.6 frames per second after the first frame, exported at 25 fps |
| Whole-clip timing | All 12 best offsets were zero frames. In 11 clips both 200 ms controls were recovered exactly. Both controls on the remaining Relaxed clip were off by 40 ms. |
| Chrome playback | Two runs of four typed lines each drew 386 of 387 frames with no scheduled audio gaps. The first sound was scheduled after 1.34–4.12 seconds, including camera changes. |
| Lip boundary test | Reapplying the layer to the three “Thursday” clips left 99 closed frames unchanged. The diagnostic detected no changes beyond the tracked contour. The “th” cue changed seven frames per portrait. |

Use `.fewzen-avatar/env/bin/python fewzen/lab/test_oral.py` after rendering the Fable clips to repeat the boundary test. It checks where the renderer draws and whether it responds to the sound cue. It cannot tell how convincing the tongue looks.

## Earlier voice-only M1 Max results

Median warm time to playable audio across three short, fixed lines includes initial silence and streaming buffer. The reply column is a separate three-prompt test from recorded speech submission through Whisper, Qwen3 8B and synthesis. It excludes hardware playback delay, meeting transport and time spent speaking.

| Voice | Fixed text | Full reply |
| --- | ---: | ---: |
| Apple Daniel via say (practice proxy) | 634 ms | — |
| Meet Bella via Docker | 2172 ms | — |
| Kokoro Daniel | 469 ms | 1331 ms |
| Kokoro George | 479 ms | — |
| Kokoro Fable | 449 ms | — |
| Kokoro Lewis | 462 ms | — |
| Qwen Aiden | 371 ms | 1303 ms |
| Qwen Ryan | 689 ms | — |

The first cold reply took 17.7 seconds, including 16.9 seconds loading Ollama's model. The lab now starts warming up on page load. Switching to Aiden can also incur a model load. Ryan produced repeated breaths on one line and is only available in the recorded test. The earlier animation modes used loudness for Aiden.

MediaPipe measured median inner lip gap as a percentage of mouth width on rendered Business clips with Kokoro Daniel. Sampling used Kokoro's predicted sound times.

| Motion | 8 M/B/P centres | 9 open vowel centres |
| --- | ---: | ---: |
| Volume | 15.13% | 11.38% |
| Speech sounds | 0.43% | 26.83% |
| Speech + expression | 0.50% | 27.06% |

This checks how well the mouth closes and opens at expected times. It cannot establish perceived sync, naturalness or long-session performance. In these earlier modes, head motion and blinks are scripted blends of precomputed poses.

## Repeat the measurements

From the repository root with the local Meet Docker image and models ready, run `bash fewzen/lab/setup.sh --bench` to regenerate samples and facial measurements. Use `--rebuild` to also regenerate the speech poses. Results and recordings live in the Git-ignored `.fewzen-avatar/lab/` directory. To repeat the full reply test with the lab running, substitute its printed port below.

```sh
.fewzen-avatar/lab/venv/bin/python fewzen/lab/turns.py http://127.0.0.1:50998
```

The local chat model sometimes claimed it could check a calendar or send a proposal. It has no such tools in practice mode. No client action is taken.

## Earlier offline speech-driven portrait

After the initial lab setup, run `bash fewzen/lab/neural.sh` to render the Business portrait with the existing Daniel recording. For a different portrait or recording, use e.g. `bash fewzen/lab/neural.sh studio .fewzen-avatar/lab/samples/george-1.wav`. The first run fetches [Ditto](https://github.com/antgroup/ditto-talkinghead) and verifies two [ONNX weights](https://huggingface.co/digital-avatar/ditto-talkinghead) totalling about 1.65 GB. The audio and portrait are processed locally. Use a short, clean recording with a unique filename. Repeating a portrait and filename replaces its output in `.fewzen-avatar/lab/`.

Ditto extracts speech features and predicts head angles and mouth motion at 25 fps. LivePortrait renders each frame, easing the lips toward rest during quiet sounds. Blinks are scripted. The old mouth-gap scores share timing predictions with the pose renderer, so a high score can coincide with visibly mistimed speech.

### Apple Silicon render modes

After lab setup, use the launcher from the project root. These are offline renders. The optional recording defaults to the same Daniel test line for every portrait.

```sh
./Fewzen.command --render business --engine metal --expressive
./Fewzen.command --render studio --engine cached
./Fewzen.command --render relaxed path/to/speech.wav --engine metal
```

| Mode | 83 frames including startup | Warm rendering |
| --- | ---: | ---: |
| Previous renderer | 74.5 s | — |
| Metal | 31.0 s | 3.26 fps |
| Metal with --expressive | 30.2 s | 3.38 fps |
| Cached preview | 18.8 s | 6.53 fps |

Single M1 Max runs with the Business portrait and daniel-1.wav at 1024 × 576 and 25 fps. Times include model loading, motion prediction and encoding. They exclude shell setup, weight verification and speech generation. Small differences between runs can reflect load. The default Metal mode packs 3D convolutions into depth windows, samples volumes directly on the GPU and overlaps CPU background processing with generation. The cached preview reuses the neutral deformation weights and visibility map. Watch for differences around teeth and lip edges. Use `--engine reference` for the original full precision networks. Reference and Metal write to the same filename. The expressive option adds upper-face motion, more head movement and softer closure during quiet sounds, and writes a separate file ending in -expressive.mp4.

Test the Metal operations against CPU reference outputs with `.fewzen-avatar/env/bin/python fewzen/lab/test_metal.py`.
