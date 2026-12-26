#!/usr/bin/env bash
# Local dev: build, then run the server, the browser bridge and some background bots.
#   ./dev.sh            # 150 bots, all of them spell-casting duelists; open http://127.0.0.1:8090
#   BOTS=40 ./dev.sh    # how many bots (default 150, 0 = just you)
#   SMART=0 ./dev.sh    # use the challenge's own tide-bot dummies instead of duelists
#   SKILL=0.6 ./dev.sh  # duelist difficulty, 0..1 (default 0.35; 0.2 easy, 0.7+ hard)
# Ports: macOS uses 7000 for AirPlay, so local runs use 7100-7115.
set -euo pipefail
cd "$(dirname "$0")"
PORT=${PORT:-7100}
SEED=${HOTSPOT_SEED:-$RANDOM}
BOTS=${BOTS:-150}
SMART=${SMART:-1}
cargo build --release -p tide-server -p tide-bot -p tide-bridge -p ley-duelist
mkdir -p results
trap 'kill 0' EXIT
HOTSPOT_SEED=$SEED ./target/release/tide-server --port "$PORT" --terrain terrain.txt > results/server.log 2>&1 &
sleep 0.5
TIDE_SERVER=127.0.0.1:$PORT ./target/release/tide-bridge --listen 127.0.0.1:${WEB_PORT:-8090} --web web &
if [ "$BOTS" -gt 0 ] && [ "$SMART" = 0 ]; then
  ./target/release/tide-bot --port "$PORT" --seed "$SEED" --terrain terrain.txt --threads 2 --mode hold --warmup instant --count "$BOTS" --secs 86400 > results/bots.log 2>&1 &
fi
if [ "$BOTS" -gt 0 ] && [ "$SMART" != 0 ]; then
  # duelists: local-only opponents that use spells (crates/duelist); never part of the benchmark
  ./target/release/ley-duelist --port "$PORT" --count "$BOTS" --skill "${SKILL:-0.35}" > results/duelists.log 2>&1 &
fi
echo "open http://127.0.0.1:${WEB_PORT:-8090}  (server log: results/server.log)"
wait
