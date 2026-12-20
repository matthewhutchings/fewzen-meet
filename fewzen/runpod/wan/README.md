# Directed video takes on a 24 GB GPU

This optional command-line workflow renders a full shot of a presenter from one authorised reference photograph, one spoken WAV and a direction for each part of the performance. The Fewzen live call and Studio defaults stay unchanged.

## Prepare a dedicated worker

Use a fresh private Linux worker with Python 3.11, PyTorch 2.7.1, CUDA 12.6, torchvision and torchaudio. The trial used one RTX 4090 and a 55 GB temporary disk. Set the allocation time limit when renting the GPU. Copy this directory to /tmp/wan on the worker. Leave the RunPod key on your own machine. No public ports are required.

Run the following in a persistent worker shell. The setup script installs ComfyUI v0.6.0 and checks the archive and five model files by SHA-256. It expects an empty /tmp/comfy path and starts the server on loopback.

```sh
bash /tmp/wan/setup.sh
```

Use a second shell on the same machine once the server is listening. Stage a JPEG and mono 16 kHz WAV as /tmp/comfy/input/executive.jpg and /tmp/comfy/input/plan.wav for the example. Use simple filenames and keep private media out of the repository. Adjust the example directions to the actual sentences and visible hand positions.

```sh
cd /tmp/comfy
python /tmp/wan/render.py /tmp/wan/example.json --out /tmp/takes
```

The renderer decodes the temporary MP4 and rejects black frames before reporting success. If this happens, check the worker log for numerical errors and confirm the remaining GPU budget before retrying. This check cannot assess lip sync or physical movement.

Download the MP4 and verify it locally before releasing the worker. Save the recipe, source media and native render for each selected take. Releasing a temporary worker discards local files. Idle time on a running worker is billable.

## Choose shot length and motion

* The [Wan 2.2 S2V workflow](https://github.com/Comfy-Org/docs/blob/main/tutorials/video/wan/wan2-2-s2v.mdx) generates 16 frames per second. Use 4n+1 frames per block. With N prompts, the graph requests (length + 3) × N − 3 frames. Two 77-frame blocks cover up to 9.8125 seconds. The renderer checks the speech duration before queuing work.
* Use one direction per block and a single WAV spanning the shot. Each extension receives the preceding latents, reference and audio encoding. The transition is approximate. Check the actual performance around the join. For a camera change, create another take with its own voice excerpt.
* Start with 960 × 544 and five steps. A larger frame or a longer block increases memory demand. If the worker cannot decode a long take, shorten the shot at a pause. Never submit a truncated utterance as a finished scene.
* Give a gesture a reason and enough time to return to rest. Review the hand against the sleeve, desk and any prop at the start, peak and recovery. Inspect eye direction, teeth and furniture as well as timing. Reject takes with visible drift, fused fingers or an abrupt change in pose.

## Optional local finishing

The native MP4 is playable on its own. For a 30 fps edit, use Python with PyTorch, OpenCV and FFmpeg. Supply a trusted local directory containing the standalone IFNet implementation (rife_arch.py) and rife426.pth from [RIFE 4.26](https://github.com/Fannovel16/ComfyUI-Frame-Interpolation). The implementation must use the local Torch device and expose IFNet with arch_ver 4.26. These third-party files are separate from the worker setup.

```sh
python finish.py desk.mp4 desk-30.mp4 --rife /path/to/local/rife
```

Finish each camera angle separately. Interpolation across a cut can blend two faces. Use the original soundtrack in the final edit. The native dimensions stay the same in this step. If delivering at 1080p, scale once after interpolation. Check sync again with the final mix.

Run offline tests from this directory with `python3 -m unittest test_wan`. For an offline view of the API graph use `python3 graph.py example.json`.
