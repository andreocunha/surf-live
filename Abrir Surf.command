#!/bin/zsh
set -eu
cd "${0:A:h}"
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"

# Prefer the usual port, without interrupting an older instance already in use.
for port in 3456 3457; do
  url="http://localhost:$port"
  if curl -fsS --max-time 2 "$url/healthz" 2>/dev/null | grep -q '"surfLive":true'; then
    open -a Safari "$url" || open "$url"
    exit 0
  fi
  if ! lsof -nP -iTCP:"$port" -sTCP:LISTEN >/dev/null; then
    export PORT="$port"
    (
      for attempt in {1..30}; do
        if curl -fsS --max-time 1 "$url/healthz" 2>/dev/null | grep -q '"surfLive":true'; then
          open -a Safari "$url" || open "$url"
          exit 0
        fi
        sleep 0.3
      done
    ) &
    exec node server.js
  fi
done
echo 'As portas 3456 e 3457 estão em uso.'
