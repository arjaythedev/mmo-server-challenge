#!/usr/bin/env bash
# Play locally: our server + the bridge (serves this folder) + 150 bots. Ctrl-C stops all three.
#   web/play.sh            then open http://127.0.0.1:8092
#   PORT=7500 WEB=8092 BOTS=150 web/play.sh
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$HERE/../../.." && pwd)"
PORT="${PORT:-7500}" WEB="${WEB:-8092}" BOTS="${BOTS:-150}"
SERVER="$HERE/../server/target/release/lantern-server"
[ -x "$SERVER" ] || (cd "$HERE/.." && ./build.sh)
[ -f "$HERE/../terrain.txt" ] || node "$HERE/gen-terrain.mjs"
[ -x "$ROOT/target/release/tide-bridge" ] && [ -x "$ROOT/target/release/tide-bot" ] || (cd "$ROOT" && cargo build --release -p tide-bridge -p tide-bot)
trap 'kill 0' EXIT
HOTSPOT_SEED=42 "$SERVER" --port "$PORT" --workers 4 --terrain "$HERE/../terrain.txt" &
sleep 0.5
TIDE_SERVER="127.0.0.1:$PORT" "$ROOT/target/release/tide-bridge" --listen "127.0.0.1:$WEB" --web "$HERE" --transport udp &
"$ROOT/target/release/tide-bot" --port "$PORT" --seed 42 --threads 2 --transport udp --mode hold --warmup instant --count "$BOTS" --secs 86400 --terrain "$HERE/../terrain.txt" > /dev/null &
echo "Lantern Wars: http://127.0.0.1:$WEB"
wait
