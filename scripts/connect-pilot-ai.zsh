#!/bin/zsh
set -eu
cd -- "${0:A:h}/.."

local_node=$(command -v node || true)
if [[ -z "$local_node" ]]; then
  local_node="$HOME/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/bin/node"
fi
if [[ ! -x "$local_node" ]]; then
  print -u2 'Node.js is required to connect the local pilot.'
  exit 1
fi

pilot_service="gui/$(id -u)/com.sylon.pilot-preview"
if ! launchctl print "$pilot_service" >/dev/null 2>&1; then
  print -u2 'The Sylon pilot preview service is missing on this Mac.'
  exit 1
fi

print 'This makes one small OpenAI request using a fictional property enquiry.'
read -rs 'sylon_api_key?Paste your OpenAI project API key (hidden), then press Return: ' </dev/tty
print
printf '%s\n' "$sylon_api_key" | "$local_node" scripts/check-pilot-ai.mjs
unset sylon_api_key

launchctl kickstart -k "$pilot_service"
print 'Open http://127.0.0.1:4318 and sign in to your pilot account.'
