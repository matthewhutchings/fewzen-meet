#!/bin/zsh
set -eu
cd "${0:A:h}"
export PATH="/Applications/Docker.app/Contents/Resources/bin:/Applications/Ollama.app/Contents/Resources:$HOME/.nvm/versions/node/v24.20.0/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
usage(){
  print 'Fewzen.command --meet <orb|business|studio|relaxed> [Meet URL]'
  print 'Fewzen.command --listen <Meet URL> <Fewzen company or workspace ID> [meeting title]'
  print '  Silent Business portrait, local recording and private transcript sync. Commands: nod, leave'
  print 'Fewzen.command --render [business|studio|relaxed] [recording.wav] [--expressive] [--engine live|detail|flashhead|metal|cached|reference]'
  print '  Live and Detail also accept --trained, --adaptive, --restore, --stable or --driver-only'
  print 'Fewzen.command --render relaxed [chuckle.wav] --laugh   Rehearse one laugh locally'
  print 'Fewzen.command --render relaxed [recording.mp4] --body|--continuous [--engine detail] [--turns turns.json] [--room photo.jpg]'
  print '  Use --body for the upper body and --continuous for a close-up'
  print "Fewzen.command --generation   Start the private generation queue and dashboard"
  print 'Fewzen.command --film script.json [--portrait business|studio|relaxed] [--engine detail|live] [--room photo.jpg] [--audio-only]'
  print 'Fewzen.command --film --brief "Audience and idea" [--from catalogue.json] [--draft-only|--audio-only]'
  print '  Films use your saved voice, portrait and mouth settings. Add --audio-only to listen first.'
  print 'Fewzen.command --train-mouth [reference.png]   Fit the calibrated 32-pose sheet locally'
  print 'Fewzen.command --train-restoration   Fit the portrait detail filter locally'
  print 'Fewzen.command --evaluate [--rerender]   Compare local renders with THEval'
  print 'Fewzen.command --refine [--trained|--adaptive] [flashhead-video.mp4 ...]   Improve an existing Pro render'
  print 'Fewzen.command --lab [business|studio|relaxed] [--trained|--adaptive|--restore|--stable]   Compare speech and facial animation locally'
  print 'Fewzen.command --workspace "Business" [--body|--continuous]   Talk to one Fewzen task list using a read key'
  print 'Fewzen.command --workspace --snapshot [--body|--continuous]   Practise with the last local test copy'
  print 'Fewzen.command --check   Verify Chrome pairing without joining'
  print 'Fewzen.command --speech <orb|business|studio|relaxed>'
  print 'During a Chrome call: camera <name>, nod, say <text>, speech on/off, leave'
}
camera=orb
case ${1:-} in
  -h|--help) usage; exit 0 ;;
  --generation) shift; exec node fewzen/generation/server.mjs "$@" ;;
  --film)
    shift
    umask 077
    unset FEWZEN_MEET_URL FEWZEN_LAB_PORT
    if [[ ${1:-} == --brief && -n ${2:-} && -z ${FEWZEN_MCP_KEY:-} && ${argv[(I)--from]} == 0 ]]; then
      read -rs 'FEWZEN_MCP_KEY?Fewzen MCP service catalogue key (hidden): '
      print
      [[ -n $FEWZEN_MCP_KEY ]] || exit 1
      export FEWZEN_MCP_KEY
    fi
    exec node fewzen/lab/film.mjs "$@" ;;
  --workspace)
    (( $# == 2 || $# == 3 )) && [[ -n $2 && ( $# == 2 || ${3:-} == --continuous || ${3:-} == --body ) ]] || { usage; exit 1; }
    if [[ $# == 3 && ! -s .fewzen-avatar/lab/mouth-model/restoration.pt ]]; then
      print 'Train the detail filter with ./Fewzen.command --train-restoration first.'
      exit 1
    fi
    umask 077
    unset FEWZEN_MEET_URL FEWZEN_LAB_PORT
    export FEWZEN_CAMERA=relaxed FEWZEN_TRAINED_MOUTH=stable
    if [[ ! -f .fewzen-avatar/lab/performance-ready || ! -s .fewzen-avatar/lab/oral-v1.npz ]]; then
      print 'Set up the neural portrait first with ./Fewzen.command --lab relaxed'
      exit 1
    fi
    if [[ $2 == --snapshot ]]; then
      unset FEWZEN_MCP_KEY
    elif [[ -z ${FEWZEN_MCP_KEY:-} ]]; then
      read -rs 'FEWZEN_MCP_KEY?Fewzen MCP read key (hidden): '
      print
      [[ -n $FEWZEN_MCP_KEY ]] || exit 1
      export FEWZEN_MCP_KEY
    fi
    shift
    exec node fewzen/lab/workspace.mjs "$@" ;;
  --evaluate)
    unset FEWZEN_MCP_KEY FEWZEN_MEET_URL
    shift
    exec bash fewzen/lab/evaluation/run.sh "$@" ;;
  --train-restoration)
    umask 077
    unset FEWZEN_MCP_KEY FEWZEN_MEET_URL
    if [[ ! -s .fewzen-avatar/lab/mouth-model/materials.npz || ! -s .fewzen-avatar/lab/mouth-model/sheet.png ]]; then
      print 'Set up the lab, cache the 32-pose sheet and train the mouth first.'
      exit 1
    fi
    export PYTHONPATH="$PWD/fewzen/lab"
    .fewzen-avatar/env/bin/python -u fewzen/lab/flashhead/detail_examples.py
    exec .fewzen-avatar/env/bin/python -u fewzen/lab/flashhead/fit_restoration.py ;;
  --train-mouth)
    shift
    umask 077
    unset FEWZEN_MCP_KEY FEWZEN_MEET_URL
    [[ -x .fewzen-avatar/env/bin/python ]] || bash fewzen/avatar/setup.sh
    exec .fewzen-avatar/env/bin/python -u fewzen/lab/flashhead/learn.py "$@" ;;
  --refine)
    shift
    umask 077
    unset FEWZEN_MCP_KEY FEWZEN_MEET_URL
    if [[ ! -x .fewzen-avatar/env/bin/python || ! -s .fewzen-avatar/lab/face.task ]]; then
      print 'Run ./Fewzen.command --render business --engine flashhead first.'
      exit 1
    fi
    export PYTHONPATH="$PWD/fewzen/lab"
    exec .fewzen-avatar/env/bin/python -u fewzen/lab/flashhead/refine.py "$@" ;;
  --render)
    shift
    umask 077
    unset FEWZEN_MCP_KEY FEWZEN_MEET_URL
    renderer=live
    for option in "$@"; do
      case "$option" in
        flashhead|--engine=flashhead) renderer=flashhead ;;
        metal|cached|reference|--engine=metal|--engine=cached|--engine=reference)
          exec bash fewzen/lab/neural.sh "$@" ;;
      esac
    done
    if [[ ! -s .fewzen-avatar/lab/samples/daniel-1.wav ]]; then bash fewzen/lab/setup.sh; fi
    if [[ $renderer == flashhead ]]; then
      for portrait in business studio relaxed; do
        if [[ ! -s .fewzen-avatar/lab/$portrait-source.png ]]; then
          bash fewzen/lab/prepare_performance.sh
          break
        fi
      done
      exec bash fewzen/lab/flashhead/run.sh "$@"
    fi
    if [[ ! -f .fewzen-avatar/lab/performance-ready || ! -s .fewzen-avatar/lab/oral-v1.npz ]]; then bash fewzen/lab/prepare_performance.sh; fi
    exec .fewzen-avatar/env/bin/python -u fewzen/lab/run_performance.py "$@" ;;
  --avatar|--speech|--lab)
    unset FEWZEN_TRAINED_MOUTH
    if [[ ${argv[-1]} == --trained || ${argv[-1]} == --adaptive || ${argv[-1]} == --restore || ${argv[-1]} == --stable ]]; then
      if [[ ! -s .fewzen-avatar/lab/mouth-model/materials.npz ]]; then
        print 'Fit the reference sheet with ./Fewzen.command --train-mouth first.'
        exit 1
      fi
      export FEWZEN_TRAINED_MOUTH=${argv[-1]#--}
      if [[ ( $FEWZEN_TRAINED_MOUTH == restore || $FEWZEN_TRAINED_MOUTH == stable ) && ! -s .fewzen-avatar/lab/mouth-model/restoration.pt ]]; then
        print 'Train the detail filter with ./Fewzen.command --train-restoration first.'
        exit 1
      fi
      set -- "${(@)argv[1,-2]}"
    fi
    (( $# <= 2 )) || { usage; exit 1; }
    option=A
    camera=${2-relaxed} ;;
  --listen)
    (( $# == 3 || $# == 4 )) && [[ -n $2 && -n $3 ]] || { usage; exit 1; }
    export FEWZEN_MEET_URL="$2" FEWZEN_CAMERA=business FEWZEN_MEET_WORKSPACE="$3" FEWZEN_MEET_TITLE="${4:-}"
    option=9
    camera=business ;;
  --meet)
    (( $# >= 2 && $# <= 3 )) || { usage; exit 1; }
    option=9
    camera=$2
    unset FEWZEN_MEET_URL
    if (( $# == 3 )); then export FEWZEN_MEET_URL="$3"; fi ;;
  https://meet.google.com/*)
    (( $# <= 2 )) || { usage; exit 1; }
    export FEWZEN_MEET_URL="$1"
    camera=${2-orb}
    option=9 ;;
  --check) exec node fewzen/check-extension.mjs ;;
  --signin) option=6 ;;
  '')
    print 'Fewzen AI   /   Local Google Meet'
    print '1  Local call   2  Call with Fewzen sync   3  Preview orb   4  Tests   5  Recover synced draft'
    print '6  Sign in to Google with your Fewzen account   7  Guest call (local)'
    print '8  Manual Chrome call   9  Fewzen AI in fewzen.com Chrome   0  Set up Chrome extension'
    print 'A  Local speech practice   M  Meet with camera selection'
    read 'option?Select or paste a Google Meet link: '
    if [[ $option == https://meet.google.com/* ]]; then
      export FEWZEN_MEET_URL="$option"
      option=9
    elif [[ $option == [mMaA] ]]; then
      if [[ $option == [mM] ]]; then option=9; else camera=relaxed; fi
      read "choice?Camera (orb, business, studio, relaxed) [$camera]: "
      camera=${choice:-$camera}
    fi ;;
  *) usage; exit 1 ;;
esac
case "$camera" in
  orb|business|studio|relaxed) export FEWZEN_CAMERA="$camera" ;;
  *) usage; exit 1 ;;
esac
[[ $option == 3 ]] && exec open fewzen/room/preview.html
node -e 'if(+process.versions.node.split(".")[0]<22)throw Error("Node 22+ required")'
if [[ $option == [aA] ]]; then
  umask 077
  unset FEWZEN_MCP_KEY FEWZEN_MEET_URL
  if [[ ! -x .fewzen-avatar/env/bin/python || ! -s .fewzen-avatar/whisper/model.bin ]]; then
    bash fewzen/avatar/setup.sh
  elif [[ $camera != orb ]]; then
    for clip in .fewzen-avatar/wide/{relaxed,business,studio}-{idle,nod}.mp4; do
      if [[ ! -s $clip ]]; then bash fewzen/avatar/setup.sh --wide; break; fi
    done
  fi
  curl -fsS http://127.0.0.1:11434/api/tags >/dev/null 2>&1 || open -a Ollama
  if [[ ! -x .fewzen-avatar/lab/venv/bin/python || ! -s .fewzen-avatar/lab/results.json || ! -s .fewzen-avatar/lab/relaxed.jpg || ! -s .fewzen-avatar/lab/business.jpg || ! -s .fewzen-avatar/lab/studio.jpg ]]; then
    bash fewzen/lab/setup.sh
  fi
  if [[ ( ! -f .fewzen-avatar/lab/performance-ready || ! -s .fewzen-avatar/lab/oral-v1.npz ) && $(uname -m) == arm64 ]]; then
    if ! bash fewzen/lab/prepare_performance.sh; then
      print 'Neural renderer setup failed. The earlier animation modes remain available.'
    fi
  fi
  exec node fewzen/avatar/server.mjs
fi
[[ $option == 4 ]] && exec node --test fewzen/test.mjs fewzen/avatar/scope.test.mjs fewzen/lab/workspace.test.mjs
[[ $option == 8 ]] && exec node fewzen/chrome.mjs
if [[ $option == 0 ]]; then
  node fewzen/pair.mjs
  node --input-type=module -e "import {openChrome} from './fewzen/chrome.mjs'; openChrome('chrome://extensions/')"
  open -R "$PWD/fewzen/extension"
  print "In fewzen.com Chrome enable Developer mode, click Load unpacked and select $PWD/fewzen/extension"
  exit 0
fi
args=()
if [[ $option == 5 ]]; then
  args=(--recover)
elif [[ $option == [12679] ]]; then
  if [[ $option == 7 ]]; then
    export FEWZEN_GUEST=1
    option=1
  fi
  image=ghcr.io/joinly-ai/joinly:v0.5.4
  if [[ $option == 9 ]]; then
    command -v ffmpeg >/dev/null || { print 'Chrome recording requires FFmpeg.'; exit 1; }
    docker info >/dev/null 2>&1 || { print 'Start Docker Desktop first.'; exit 1; }
    if [[ ${1:-} == --listen ]]; then
      umask 077
      exec caffeinate -i node fewzen/local.mjs --chrome --listen-only
    fi
    curl -fsS http://127.0.0.1:11434/api/tags >/dev/null 2>&1 || { print 'Start Ollama first.'; exit 1; }
    umask 077
    exec node fewzen/local.mjs --local --chrome
  fi
  docker info >/dev/null 2>&1 || open -a Docker
  if [[ $option == 6 ]]; then
    for i in {1..60}; do
      docker info >/dev/null 2>&1 && break
      sleep 2
    done
    docker image inspect "$image" >/dev/null 2>&1 || docker pull "$image"
    umask 077
    exec node fewzen/account.mjs
  fi
  curl -fsS http://127.0.0.1:11434/api/tags >/dev/null 2>&1 || open -a Ollama
  print 'Checking Docker and Ollama…'
  for i in {1..60}; do
    if docker info >/dev/null 2>&1 && curl -fsS http://127.0.0.1:11434/api/tags >/dev/null 2>&1; then break; fi
    sleep 2
  done
  docker info >/dev/null
  curl -fsS http://127.0.0.1:11434/api/tags >/dev/null
  docker image inspect "$image" >/dev/null 2>&1 || docker pull "$image"
  OLLAMA_HOST=http://127.0.0.1:11434 ollama show qwen3:8b >/dev/null || OLLAMA_HOST=http://127.0.0.1:11434 ollama pull qwen3:8b
  if [[ $option == 1 ]]; then args=(--local); fi
else
  exit 1
fi
if [[ $option != 1 && $option != 9 && -z ${FEWZEN_MCP_KEY:-} ]]; then
  read -rs 'FEWZEN_MCP_KEY?Fewzen staff MCP read/write key (hidden): '
  print
  [[ -n $FEWZEN_MCP_KEY ]] || exit 1
  export FEWZEN_MCP_KEY
fi
umask 077
exec node fewzen/local.mjs "${args[@]}"
