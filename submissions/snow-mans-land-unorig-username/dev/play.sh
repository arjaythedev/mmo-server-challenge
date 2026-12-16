#!/usr/bin/env bash
# Local play: our server on 7100, tide-bridge on 8080 (open http://localhost:8080) and 1000 tide-bots, all in one
# sml-dev container. No --network host: Docker Desktop does not expose those ports to macOS, -p does.
# SEED sets the hotspot seed for the server AND the bots (they must match or the bots chase the wrong spot);
# both also get the same map, terrain.txt, since the hotspot path depends on it.
# BOT_SECS sets how long the bots run (default 3600); the container stops when they do. BOT_COUNT sets how many (default 1000).
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
sub="$(dirname "$here")"
WT="$(cd "$sub/../.." && pwd)"
SEED="${SEED:-42}"
BOT_SECS="${BOT_SECS:-3600}"
BOT_COUNT="${BOT_COUNT:-1000}"
if ! docker image inspect sml-dev >/dev/null 2>&1; then
  docker build -t sml-dev -f "$here/Dockerfile" "$sub"
fi
exec docker run --rm --init --name "${NAME:-sml-play}" -p 8080:8080 --ulimit nofile=1048576:1048576 \
  -v "$WT:/repo" -v "${SML_TARGET:-sml-target}":/target -v sml-cargo:/home/entrant/.cargo \
  -e CARGO_TARGET_DIR=/target -e SEED="$SEED" -e BOT_SECS="$BOT_SECS" -e BOT_COUNT="$BOT_COUNT" -u entrant -w /repo/submissions/snow-mans-land-unorig-username sml-dev bash -c '
set -euo pipefail
cargo build --release --locked -p snow-mans-land-server
cargo build --release --locked --manifest-path /repo/Cargo.toml -p tide-bot -p tide-bridge
trap "kill 0" EXIT
/target/release/snow-mans-land-server --port 7100 --seed "$SEED" --terrain terrain.txt &
sleep 1
TIDE_SERVER=127.0.0.1:7100 /target/release/tide-bridge --listen 0.0.0.0:8080 --web web --data data &
/target/release/tide-bot --port 7100 --seed "$SEED" --terrain terrain.txt --mode hold --count "$BOT_COUNT" --secs "$BOT_SECS" --warmup instant &
wait -n
'
