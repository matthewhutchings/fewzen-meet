# Matthew presentation

From the repository root, with Node, Chrome, unzip, ffmpeg, ffprobe and the local Fewzen renders and narration jobs available, run

```sh
npm ci --prefix fewzen/three
npm ci --prefix fewzen/three/showcase
node fewzen/three/showcase/build.mjs
node fewzen/three/showcase/serve.mjs
```

Open http://127.0.0.1:8793/ or open the built `.fewzen-avatar/showcase/index.html` in Chrome. The source HTML here is a template. The build embeds film details, captions, chapter timings and voice transcripts into the page. Video, posters and narration load from the adjacent media directory.

Use Present for the guided sequence. Left and right arrows navigate clips. In the library, select a category or expand the first six selections to see every film.

To package for offline use, check the media directory for stale exports after changing the film list. Create a fresh ZIP containing just the built page and media directory. Extract it before playback.

The featured language films use the MP4s and Thumbnails/*.webp in outputs, with the matching VTT files. Keep Fewzen-Vercel-All-9.zip there for its en-GB caption track. The English and Fixed comparison cuts share Fewzen-English.vtt. Re-start the preview server after adding new media filenames.


## Interactive header

The build takes the lab export at `.fewzen-avatar/three-test/Matthew-3D.glb` and copies the geometry, materials and idle and speech morph targets into a compressed bundle. The extracted folder contains a recoverable 3D asset. Only distribute it where sharing that model is intended. Clicking Matthew plays the local 20-second welcome. The build uses the narration and phone timings from the saved generation job listed in welcome.mjs. No microphone or online voice service is used during playback. Chrome renders the neutral first frame at build time for the loading and WebGL fallback image.

Move the pointer across the header or tap on a touchscreen. The pause control and reduced motion preference stop animation. Opening a film, scrolling the portrait out of view or hiding the tab suspends drawing.

## Featured comparisons

Before the first build, run `.fewzen-avatar/lab/measure/bin/python fewzen/three/showcase/comparisons.py` from the repository root with Pillow, the local 3D test renders, the English and Spanish edits and the macOS Arial Bold font available. This creates four comparison films and posters in the built media directory. Run it again after changing the source clips. The page includes each comparison in the film library and in the muted preview sections.
