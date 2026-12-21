# Fewzen Meet · local Google Meet pilot

The paired Chrome joiner uses local Whisper or Google Meet captions for transcription, Qwen3 8B for wake-word replies and local Ming Tuned for speech. The paired Chrome camera can display the speech-reactive orb or a selected portrait. Google Meet still requires internet. No paid meeting API or external inference key is needed.

## Record a scripted video

Open [the film guide](fewzen/lab/README.md#scripted-films) to draft a script from the Fewzen service catalogue, listen to it and render a private presenter video. On this Mac, open `.fewzen-avatar/films/review.html` for the selected Studio and Business films. New briefs on this Mac use the local Matthew voice and restrained mouth by default. The `--film` command runs independently of Google Meet.

## Choose a camera

Run one command from the repository root. Each Meet command asks for a link. You can also append a quoted Google Meet URL to join directly. Reload **Fewzen Meet Local** once in `chrome://extensions` after updating the camera code. Run `./Fewzen.command --check` to verify the paired Chrome profile without sending a meeting link. The launcher opens a local connection page in the fewzen.com profile if the extension has not responded within 2.5 seconds. Keep the window open and obtain consent for recording and transcription before joining.

| Camera | Join with Chrome | Local speech practice |
| --- | --- | --- |
| Business | `./Fewzen.command --meet business` | `./Fewzen.command --speech business` |
| Studio | `./Fewzen.command --meet studio` | `./Fewzen.command --speech studio` |
| Relaxed | `./Fewzen.command --meet relaxed` | `./Fewzen.command --speech relaxed` |
| Orb | `./Fewzen.command --meet orb` | `./Fewzen.command --speech orb` |

Double-click the launcher and choose **M** or **A** for the same choices. A bare Meet URL and option **9** still start with the orb. The separate Joinly flows retain their existing orb. Camera choice grants no workspace access. Portraits need the rendered files below. Run the local portrait preview first on a new installation.

### Listen and sync a private draft

After everyone agrees to AI participation, recording and transcript sharing, run `./Fewzen.command --listen "https://meet.google.com/abc-defg-hij" "Company name" "Call title"` with your link and workspace. Use the workspace UUID when company names are ambiguous. Chrome stays speech-locked. The launcher prints the private draft URL on the first successful save and checks for new entries every five seconds. A revision can update an existing entry without changing the entry count. Verify that text arrives while someone is speaking. Meet captions can work even if the recorded audio track is silent.

Reload **Fewzen Meet Local** from Chrome Extensions after the last call ends to activate updated caption handling. Reloading during a call disconnects the recorder.

### While the Chrome meeting is running

Type a command in the launcher's Terminal window and press Return.

- `camera business`, `camera studio`, `camera relaxed` or `camera orb` switches the outgoing camera. Look for the **Meet media** confirmation.
- `nod` triggers a portrait nod. Portraits also nod when preparing a reply.
- `say Hello everyone` speaks that text aloud to the meeting. Wait for admission and any current reply to finish.
- `speech off` disables automatic answers to wake-word questions. It leaves manual speech, any audio already playing, recording and transcription enabled. `speech on` restores automatic answers.
- `leave` ends the session and finalises the recording.

## Talk to a portrait locally

Choose **A** in `Fewzen.command` or run `./Fewzen.command --avatar`. Chrome opens a loopback-only rehearsal page. Select **Start talking**, allow the microphone, then **Stop & send**. Each turn stops at 45 seconds. You can also type, mute replies or trigger a nod. Press Ctrl+C in the launcher terminal to stop the server.

Run `./Fewzen.command --lab business` to start with Business. Studio and Relaxed use the same controls. **Speak line** reads the exact text. **Send** asks the local Ollama model. Practice uses Whisper base.en and Qwen3 8B. Switching portraits clears chat and context. The lab has no CRM or calendar access. Its voice and animation settings are separate from Meet.

On Apple Silicon, **Fable · British** and **Neural · live** are the practice defaults after setup. The Mac generates motion from the actual speech and prepares frames ahead of audio playback. Kokoro voices also supply timing for tongue and lip contacts. The rig estimates teeth and tongue from the visible face. The portraits contain no dental reference. The blind test saves your scores locally. Open **Compare the mouths** for a half-speed review if the comparison clips have been built.

Run `./Fewzen.command --lab business --trained` to try the [mouth trained from the 32 reference poses](fewzen/lab/README.md#trained-mouth). Select **Neural · live** to switch back. Choose **Compare the trained mouth with the original** for a half-speed close-up. This experiment leaves Meet unchanged.

Use `./Fewzen.command --lab business --stable` to try the [stabilised lip texture and teeth](fewzen/lab/README.md#detail-during-movement). Open **Compare lip stability and teeth** to see Restored on the left and Stable on the right. Run `./Fewzen.command --evaluate` to [measure the five versions locally](fewzen/lab/README.md#measure-the-mouth-with-theval), then reload the lab and open **See measurements**.

Run `./Fewzen.command --render business` to export a short example or `./Fewzen.command --render studio path/to/recording.wav --engine detail` for a slower, more detailed render. Open the printed MP4 path. The [lab guide](fewzen/lab/README.md) covers comparison clips and timing checks.

Try `./Fewzen.command --render business --engine flashhead` for an offline [SoulX-FlashHead Pro](https://github.com/Soul-AILab/SoulX-FlashHead) export from a still photo and Fable audio. Studio and Relaxed also work. On the M1 Max, a few seconds of speech take about two minutes to render. See the [local comparison instructions](fewzen/lab/README.md#soulx-flashhead-pro) for the side-by-side review.

First setup downloads models and uses Docker for the Meet voice benchmark. After changing a photo, rebuild the portraits as described below, then run `bash fewzen/lab/setup.sh --rebuild`. See [benchmark results and instructions](fewzen/lab/README.md).

The three original PNG filenames are listed in `fewzen/avatar/render.py`. Keep the files at the repository root. They and the generated `.fewzen-avatar/` directory are ignored by Git. The first build needs Git, uv, FFmpeg with libx264, and internet to fetch code, dependencies and weights. Run `bash fewzen/avatar/setup.sh` to rebuild after changing a photo. It uses pinned [LivePortrait](https://github.com/KlingAIResearch/LivePortrait) code with per-photo crops and no InsightFace detector. Local rendering takes several minutes. The local [MODNet](https://huggingface.co/Xenova/modnet) model separates the moving portraits from the original rooms. The renderer combines each portrait with a matching background from `fewzen/avatar/rooms.png`. Run `bash fewzen/avatar/setup.sh --wide` to rebuild the 16:9 videos from existing square loops. Open `.fewzen-avatar/wide/portraits.mp4` to review Business, Studio and Relaxed in sequence. Reload Fewzen Meet Local in Chrome after leaving any active meeting to use version 1.7.0 or later.

`fewzen/avatar/scope.mjs` is a separate policy for a future trusted roster adapter. It requires verified email addresses for every external attendee, all matching exactly one common workspace in the Fewzen client directory. Otherwise it selects Business with no workspace tools. The only Studio lookup currently implemented returns the bound workspace name. A portrait selection cannot authorise access. The existing manual sync flow is independent.

### Ask about a Fewzen workspace

Run `./Fewzen.command --workspace "Business"` after setting up the neural lab and starting Ollama with Qwen3 8B. Use the exact name or ID of one workspace. Enter a Fewzen MCP read key at the hidden Terminal prompt or use the existing `FEWZEN_MCP_KEY` environment variable. The launcher uses the read guide, directory and that workspace's current snapshot. The browser receives a temporary local session token. Keep the preview link private and stop the server with Ctrl+C.

The Relaxed portrait answers by voice or text. Try “How many tasks are still open?”, then “How many of those are overdue?” Counts use London dates. Broader questions use local Qwen with the workspace name, phase, task titles, statuses, due dates and recent conversation. Verify important answers against the task list. This mode has no meeting bridge or write actions.

**Look up tasks while I speak** starts a fresh read when recording begins. It is used for that turn only and expires after 15 seconds. Untick it to compare a read after transcription. Typed questions always read on Send. The MCP time measures the lookup alone. First frame and MP4 times include the wait after Send, so these numbers can overlap. Use **Save reply as MP4** before the next question. The file uses the same frames and audio as the live response, with no titles.

For this Mac's saved test copy, run `./Fewzen.command --workspace --snapshot`. The capture time appears in the header. The copy lives at `.fewzen-avatar/data-tests/tasks.json` outside Git. This mode makes no CRM requests and uses the capture date for overdue counts. The ordinary `--lab`, `--speech` and Meet flows are separate.

Append `--body` to either workspace command for a chest-up 720p view with breathing and small shoulder and arm movements. Use `--continuous` to start closer. Switch between them under **Framing** between replies. See [continuous camera and 1080p exports](fewzen/lab/README.md#continuous-camera-and-1080p-exports) for setup, comparisons and timing measurements.

## Quick start

Use a Mac with Docker Desktop, Ollama and Node 22+. From the fork root run `zsh Fewzen.command` or make it executable with `chmod +x Fewzen.command` and double-click it. First use starts Docker and Ollama and downloads missing models and the official Joinly container, which can take several GB. The launcher uses the pinned release image and mounts only the local worker folder read-only. No Joinly HTTP server is exposed.

1. **Local call.** Start an empty Google Meet that allows guests. Get everyone’s consent to AI transcription first. Choose 1, paste the link and press Return to request admission immediately. Admit Fewzen AI and ask “Fewzen, what have we discussed?” Pause after questions. Type `leave` in Terminal and press Return to stop.
2. **Call with Fewzen sync.** Choose 2 and enter a staff read/write key at the hidden prompt. Select an internal test workspace. Only the Mac process uses this key. A private meeting draft updates roughly every five seconds as speech arrives. Ask “Fewzen, transcript status?” for the confirmed count.
3. **Preview orb.** Offline visual rehearsal with simulated states.
4. **Tests.** Offline checks with simulated Docker, Ollama and MCP responses.
5. **Recover synced draft.** After stopping a synced call, retry a failed save into the same workspace. This cannot upload a local-only call.

## Use your existing fewzen.com Chrome profile on macOS

1. Once, run `./Fewzen.command` and choose **0**. In the fewzen.com profile, enable Developer mode in Chrome Extensions, click **Load unpacked** and select the **fewzen/extension** directory highlighted in Finder. If already installed, reload it and accept the updated Meet permission. Install in only one profile. Keep the local pairing file private.
2. Leave a normal Chrome window open in that profile with the desired Google account signed in. Start Docker Desktop and Ollama. After obtaining consent for audio and video recording and transcription, run `./Fewzen.command https://meet.google.com/abc-defg-hij` with your link, or choose **9** and paste it. Leave the terminal running. The extension checks when the local connection page opens and every 30 seconds. It activates a locally muted Meet tab and keeps it selected. Leave it visible so Meet continues rendering captions during the call. It clicks **Join here too** when you’re already on the call, preserving the original connection. It retries **Join here too** up to twice if the control remains available. It never selects **Switch here**. For a first connection it uses **Join now** or **Ask to join**. The host may still need to admit the account.
3. Speak from your original call or a separate participant account. Type `leave` in Terminal to close the bot tab. If Meet needs a sign-in, permission or account choice, check the tab manually. No calendar access is used.

Option **8** opens a regular manual call. Option **9** uses the account’s identity, the selected camera and a synthetic microphone. Incoming speech is mixed under the label Meeting. The audio goes to local Docker speech processing and the transcript stays local. Chrome and Meet may change behaviour, so verify audio and video with a second participant before relying on it.

### Recordings in Chrome mode

With extension 1.7.0 and FFmpeg installed, the direct Meet link command and option 9 record automatically after admission. Get consent beforehand. Fewzen joins silently. Portraits have no overlaid text. The orb retains its status label. Tell everyone about the AI and recording before joining. This is a local recorder, so Google’s native recording indicator does not appear.

Type `leave` in Terminal and wait for the file paths before quitting. The files share a name under `~/Library/Application Support/Fewzen Meet Local/`. The MP4 uses a 1080p, 10 fps layout of incoming video tracks and mixed sound. It prioritises screen shares detected from presentation labels or track metadata. When Meet does not label the share, the recorder favours a much larger video tile or higher-resolution feed and otherwise uses a grid. The M4A contains the same mix of incoming voices and generated speech. The JSON stores the transcript. The recording cannot show video that Meet did not send. If no remote video arrives, the recording shows a waiting message. The orb goes to the virtual camera independently. Check Terminal for outgoing video packets and confirm the orb on a second device. When presenting, look for incoming video feeds in Terminal. A participant who disables video, network throttling or host settings can limit the media delivered to the recording.

Files are local and unencrypted. An interrupted conversion may leave temporary MKV video and 24 kHz mono signed 16-bit little-endian audio. Terminal reports incoming tracks and outbound packet counts. Generated speech in the recording alone does not establish that other participants heard it.

## Alternative Docker browser sign-in on macOS

Choose **6** with no signed-in calls running. Terminal prints a short-lived Screen Sharing password. Use it only in the Mac Screen Sharing prompt. In the Chromium window check that you are on accounts.google.com, then sign in with the dedicated Fewzen account and complete verification. Skip password saving. Check the account shown on Meet, close Chromium with Control+W and press Return in Terminal. The display closes after 15 minutes. Google may refuse this browser or require another sign-in later.

Options **1** and **2** now use the saved profile. Participants see the Google account name and photo. Choose **7** for a local guest call. Use **6** again to sign out in Chromium or refresh the session. Only one signed-in call or sign-in can use the profile at a time.

The Docker volume `fewzen-meet-google` holds sensitive browser session data. Anyone with access to Docker on this Mac could access it. Use a dedicated account and do not share the volume. The login display is password protected and published on Mac loopback only during setup. The launcher does not need a Google API key.

## Limits

This pilot uses English speech and a standard synthetic voice. The wake phrase is matched against recognised text. It may miss an address or mishear “fusion”. Wait until the agent finishes speaking before asking again. Speaker attribution and the browser controls depend on Meet. Signed-in access still depends on the host and Google account policies. If the host stops the call, verify the participant has left and stop the launcher.

Transcripts appear in Terminal and in owner-only, unencrypted JSON files under `~/Library/Application Support/Fewzen Meet Local`. Keep the computer awake and remove local files after review as appropriate. With sync enabled the current Fewzen transcript limit is 100,000 characters. Beyond this the local file continues but cloud sync stops. Local replies use recent spoken context. The assistant has no spoken access to project files, publication or arbitrary actions.

The upstream Joinly documentation below covers other configurations. The Fewzen launcher does not need those setup steps.

---

<p align="center">
  <a href="https://github.com/joinly-ai/assets">
    <picture>
      <source
        media="(prefers-color-scheme: dark)"
        srcset="https://raw.githubusercontent.com/joinly-ai/assets/main/animations/logo-animations/joinly_logo_black_cropped.gif"
      >
      <img
        alt="Animated joinly.ai logo"
        src="https://raw.githubusercontent.com/joinly-ai/assets/main/animations/logo-animations/joinly_logo_light_cropped.gif"
      >
    </picture>
  </a>
</p>

[![GitHub Release](https://img.shields.io/github/v/release/joinly-ai/joinly?sytle=flat&label=Release&labelColor=black&color=%237B2CBF)](https://github.com/joinly-ai/joinly/releases)
[![GitHub License](https://img.shields.io/github/license/joinly-ai/joinly?style=flat&label=License&labelColor=black&color=%237B2CBF)](LICENSE) 
[![GitHub Repo stars](https://img.shields.io/github/stars/joinly-ai/joinly?style=flat&logo=github&logoColor=white&label=Stars&labelColor=black&color=7B2CBF)](https://github.com/joinly-ai/joinly)
[![Discord](https://img.shields.io/discord/1377431745632145500?style=flat&logo=discord&logoColor=white&label=Discord&labelColor=black&color=7B2CBF)](https://discord.com/invite/AN5NEBkS4d) 
[![GitHub Discussions](https://img.shields.io/github/discussions/joinly-ai/joinly?style=flat&labelColor=black&label=Discussions&color=%237B2CBF)](https://github.com/joinly-ai/joinly/discussions)
[![joinly cloud](https://img.shields.io/badge/joinly.ai_cloud-☁️-%237B2CBF?style=flat&labelColor=black)](https://cloud.joinly.ai)

<h1 align="center">Make your meetings accessible to AI Agents 🤖</h1>

**joinly.ai** is a connector middleware designed to enable AI agents to join and actively participate in video calls. Through its MCP server, joinly.ai provides essential [meeting tools](#tools) and [resources](#resources) that can equip any AI agent with the skills to perform tasks and interact with you in real time during your meetings.

> Want to dive right in? Jump to the [Quickstart](#zap-quickstart)!
> Want to know more? Visit our [website](https://joinly.ai/)!

> [!IMPORTANT]  
> Don't want the hustle of setting everything up? Try our [cloud](https://cloud.joinly.ai) first! ☁️🚀


# :sparkles: Features
- **Live Interaction**: Lets your agents execute tasks and respond in real-time by voice or chat within your meetings
- **Conversational flow**: Built-in logic that ensures natural conversations by handling interruptions and multi-speaker interactions
- **Cross-platform**: Join Google Meet, Zoom, and Microsoft Teams (or any available over the browser)
- **Bring-your-own-LLM**: Works with all LLM providers (also locally with Ollama)
- **Choose-your-preferred-TTS/STT**: Modular design supports multiple services - Whisper/Deepgram for STT and Kokoro/ElevenLabs/Deepgram for TTS (and more to come...)
- **100% open-source, self-hosted and privacy-first** :rocket:

# :video_camera: Demos
### GitHub
[![GitHub Demo](https://raw.githubusercontent.com/joinly-ai/assets/main/images/others/github-demo.png)](https://youtu.be/XWolVuxw8I8)
> In this demo video, joinly answers the question 'What is Joinly?' by accessing the latest news from the web. It then creates an issue in a GitHub demo repository.
### Notion
[![Notion Demo](https://raw.githubusercontent.com/joinly-ai/assets/main/images/others/notion-demo.png)](https://www.youtube.com/watch?v=pvYqZi2KeI0)
> In this demo video, we connect joinly to our notion via MCP and let it edit the content of a page content live in the meeting. 

Any ideas what we should build next? [Write us!](https://discord.com/invite/AN5NEBkS4d) :rocket:

# :zap: Quickstart
Run joinly via Docker with a basic conversational agent client.

> [!IMPORTANT]
> **Prerequisites**: [Docker installation](https://docs.docker.com/engine/install/)

Create a new folder `joinly` or clone this repository (not mandatory for the following steps). In this directory, create a new `.env` file with a valid API key for the LLM provider you want to use, e.g. OpenAI:

> [!TIP]
> You can find the OpenAI API key [here](https://platform.openai.com/api-keys)

```Dotenv
# .env
# for OpenAI LLM
# change key and model to your desired one
JOINLY_LLM_MODEL=gpt-4o
JOINLY_LLM_PROVIDER=openai
OPENAI_API_KEY=your-openai-api-key
```

> [!NOTE]
> See [.env.example](.env.example) for complete configuration options including Anthropic (Claude) and Ollama setups. Replace the placeholder values with your actual API keys and adjust the model name as needed. Delete the placeholder values of the providers you don't use.


Pull the Docker image (~2.3GB since it packages browser and models):
```bash
docker pull ghcr.io/joinly-ai/joinly:latest
```

Launch your meeting in [Zoom](https://www.zoom.com), [Google Meet](https://meet.google.com) or Teams and let joinly join the meeting using the meeting link as `<MeetingURL>`. Then, run the following command from the folder where you created the `.env` file:
```bash  
docker run --env-file .env ghcr.io/joinly-ai/joinly:latest --client <MeetingURL>
```
> :red_circle: Having trouble getting started? Let's figure it out together on our [discord](https://discord.com/invite/AN5NEBkS4d)! 

# :technologist: Run a custom client
In Quickstart, we ran the Docker Container directly as a client using `--client`. But we can also run it as a server and connect to it from outside the container, which allows us to connect other MCP servers. Here, we run a custom client using the [joinly-client package](https://pypi.org/project/joinly-client/) and connect it to the joinly MCP server.

> [!IMPORTANT]
> **Prerequisites**: do the [Quickstart](#zap-quickstart) (except the last command), [install uv](https://github.com/astral-sh/uv), and open two terminals

Start the joinly server in the first terminal (note, we are not using `--client` here and publish port `8000` on `localhost` only):
```bash  
docker run -p 127.0.0.1:8000:8000 ghcr.io/joinly-ai/joinly:latest
```

> [!WARNING]
> The joinly MCP server has no authentication and accepts client-supplied configuration, so it is meant to run locally with a single trusted client. Bind it to `localhost` (as above) and do not expose the port to a network.

While the server is running, start the example client implementation in the second terminal window to connect to it and join a meeting:
```bash  
uvx joinly-client --env-file .env <MeetingUrl>
```

## Add MCP servers to the client
Add the tools of any MCP server to the agent by providing a JSON configuration. The configuration file can contain multiple entries under `"mcpServers"` which will all be available as tools in the meeting (see [fastmcp client docs](https://gofastmcp.com/clients/client) for config syntax):

```json
{
    "mcpServers": {
        "localServer": {
            "command": "npx",
            "args": ["-y", "package@0.1.0"]
        },
        "remoteServer": {
            "url": "http://mcp.example.com",
            "auth": "oauth"
        }
    }
}
```

Add for example a [Tavily config](examples/config_tavily.json) for web searching, then run the client using the config file, here named `config.json`:

```bash
uvx joinly-client --env-file .env --mcp-config config.json <MeetingUrl>
```

# :wrench: Configurations

Configurations can be given via env variables and/or command line args. Here is a list of common configuration options, which can be used when starting the docker container:
```bash
docker run --env-file .env -p 127.0.0.1:8000:8000 ghcr.io/joinly-ai/joinly:latest <MyOptionArgs>
```

Alternatively, you can pass `--name`, `--lang`, and [provider settings](#providers) as command line arguments using `joinly-client`, which will override settings of the server:
```bash
uvx joinly-client <MyOptionArgs> <MeetingUrl>
```

## Basic Settings

In general, the docker image provides an MCP server which is started by default. But to quickly get started, we also include a client implementation that can be used via `--client`. Note, in this case no server is started and no other client can connect to it.

```bash
# Start directly as client; default is as server, to which a custom client can connect
--client <MeetingUrl>

# Change participant name (default: joinly)
--name "AI Assistant"

# Change language of TTS/STT (default: en)
# Note, availability depends on the TTS/STT provider
--lang de

# Change host & port of the joinly MCP server
--host 0.0.0.0 --port 8000
```

## Providers

### Text-to-Speech
```bash
# Kokoro (local) TTS (default)
--tts kokoro
--tts-arg voice=<VoiceName>  # optionally, set different voice

# ElevenLabs TTS, include ELEVENLABS_API_KEY in .env
--tts elevenlabs
--tts-arg voice_id=<VoiceID>  # optionally, set different voice

# Deepgram TTS, include DEEPGRAM_API_KEY in .env
--tts deepgram
--tts-arg model_name=<ModelName>  # optionally, set different model (voice)
```

### Transcription
```bash
# Whisper (local) STT (default)
--stt whisper
--stt-arg model_name=<ModelName>  # optionally, set different model (default: base), for GPU support see below

# Deepgram STT, include DEEPGRAM_API_KEY in .env
--stt deepgram
--stt-arg model_name=<ModelName>  # optionally, set different model
```

## Debugging
```bash
# Start browser with a VNC server for debugging;
# forward the port and connect to it using a VNC client
--vnc-server --vnc-server-port 5900

# Logging
-v  # or -vv, -vvv

# Help
--help
```

## GPU Support

We provide a Docker image with CUDA GPU support for running the transcription and TTS models on a GPU. To use it, you need to have the [NVIDIA Container Toolkit](https://docs.nvidia.com/datacenter/cloud-native/container-toolkit/latest/install-guide.html) installed and `CUDA >= 12.6`. Then pull the CUDA-enabled image:
```bash
docker pull ghcr.io/joinly-ai/joinly:latest-cuda
```

Run as client or server with the same commands as above, but use the `joinly:{version}-cuda` image and set `--gpus all`:
```bash
# Run as server
docker run --gpus all --env-file .env -p 8000:8000 ghcr.io/joinly-ai/joinly:latest-cuda -v
# Run as client
docker run --gpus all --env-file .env ghcr.io/joinly-ai/joinly:latest-cuda -v --client <MeetingURL>
```

By default, the `joinly` image uses the Whisper model `base` for transcription, since it still runs reasonably fast on CPU. For `cuda`, it automatically defaults to `distil-large-v3` for significantly better transcription quality. You can change the model by setting `--stt-arg model_name=<model_name>` (e.g., `--stt-arg model_name=large-v3`). However, only the respective default models are packaged in the docker image, so it will start to download the model weights on container start.

# :test_tube: Create your own agent

You can also write your own agent and connect it to our joinly MCP server. See the [code examples](https://github.com/joinly-ai/joinly/client/README.md#code-usage) for the joinly-client package or the [client_example.py](examples/client_example.py) if you want a starting point that doesn't depend on our framework.

The joinly MCP server provides following tools and resources:

### Tools

- **`join_meeting`** - Join meeting with URL, participant name, and optional passcode
- **`leave_meeting`** - Leave the current meeting
- **`speak_text`** - Speak text using TTS (requires `text` parameter)
- **`send_chat_message`** - Send chat message (requires `message` parameter)
- **`mute_yourself`** - Mute microphone
- **`unmute_yourself`** - Unmute microphone
- **`get_chat_history`** - Get current meeting chat history in JSON format
- **`get_participants`** - Get current meeting participants in JSON format
- **`get_transcript`** - Get current meeting transcript in JSON format, optionally filtered by minutes
- **`get_video_snapshot`** - Get an image from the current meeting, e.g., view a current screenshare

### Resources

- **`transcript://live`** - Live meeting transcript in JSON format, including timestamps and speaker information. Subscribable for real-time updates when new utterances are added.

# :building_construction: Developing joinly.ai

For development we recommend using the development container, which installs all necessary dependencies. To get started, install the DevContainer Extension for Visual Studio Code, open the repository and choose **Reopen in Container**.

<img src="https://raw.githubusercontent.com/joinly-ai/assets/main/images/others/reopen_in_container.png" width="500" alt="Reopen in Devcontainer">

The installation can take some time, since it downloads all packages as well as models for Whisper/Kokoro and the Chromium browser. At the end, it automatically invokes the [download_assets.py](scripts/download_assets.py) script. If you see errors like `Missing kokoro-v1.0.onnx`, run this script manually using:
```bash
uv run scripts/download_assets.py
```

We'd love to see what you are using it for or building with it. Showcase your work on our [discord](https://discord.com/invite/AN5NEBkS4d)
# :pencil2: Roadmap

**Meeting**
- [x] Meeting chat access
- [ ] Camera in video call with status updates
- [ ] Enable screen share during video conferences
- [ ] Participant metadata and joining/leaving
- [ ] Improve browser agent capabilities

**Conversation**
- [x] Speaker attribute for transcription
- [ ] Improve client memory: reduce token usage, allow persistence across meetings
events
- [ ] Improve End-of-Utterance/turn-taking detection
- [ ] Human approval mechanism from inside the meeting

**Integrations**
- [ ] Showcase how to add agents using the A2A protocol
- [ ] Add more provider integrations (STT, TTS)
- [ ] Integrate meeting platform SDKs
- [ ] Add alternative open-source meeting provider
- [ ] Add support for Speech2Speech models
  
# :busts_in_silhouette: Contributing
Contributions are always welcome! Feel free to open issues for bugs or submit a feature request. We'll do our best to review all contributions promptly and help merge your changes.

Please check our [Roadmap](#pencil2-roadmap) and don't hesitate to reach out to us!

# :memo: License
This project is licensed under the MIT License ‒ see the [LICENSE](LICENSE) file for details.

# :speech_balloon: Getting help
If you have questions or feedback, or if you would like to chat with the maintainers or other community members, please use the following links:
-  [Join our Discord](https://discord.com/invite/AN5NEBkS4d)
-  [Explore our GitHub Discussions](https://github.com/joinly-ai/joinly/discussions)

<div align="center">
Made with ❤️ in Osnabrück
 </div>
