#!/bin/zsh
set -eu
cd "${0:A:h}"
export PATH="/Applications/Docker.app/Contents/Resources/bin:/Applications/Ollama.app/Contents/Resources:$HOME/.nvm/versions/node/v24.20.0/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
print 'Fewzen AI   /   Local Google Meet'
print '1  Local call   2  Call with Fewzen sync   3  Preview orb   4  Tests   5  Recover synced draft'
read 'option?Select: '
[[ $option == 3 ]] && exec open fewzen/room/preview.html
node -e 'if(+process.versions.node.split(".")[0]<22)throw Error("Node 22+ required")'
[[ $option == 4 ]] && exec node --test fewzen/test.mjs
args=()
if [[ $option == 5 ]]; then
  args=(--recover)
elif [[ $option == 1 || $option == 2 ]]; then
  image=ghcr.io/joinly-ai/joinly:v0.5.4
  docker info >/dev/null 2>&1 || open -a Docker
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
if [[ $option != 1 && -z ${FEWZEN_MCP_KEY:-} ]]; then
  read -rs 'FEWZEN_MCP_KEY?Fewzen staff MCP read/write key (hidden): '
  print
  [[ -n $FEWZEN_MCP_KEY ]] || exit 1
  export FEWZEN_MCP_KEY
fi
umask 077
exec node fewzen/local.mjs "${args[@]}"
