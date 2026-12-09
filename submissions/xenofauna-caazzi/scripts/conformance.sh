#!/usr/bin/env bash
# Local conformance gate. Builds the server, starts it, runs the official bot
# in check mode, and tears everything down.
#
#   ./scripts/conformance.sh                 full 200-bot, 120 s check
#   FAST=1 ./scripts/conformance.sh          quick 20-bot, 15 s smoke
#   PORT=7601 COUNT=500 SECS=60 ./scripts/conformance.sh
#
# The bot lives in the challenge checkout, not in this submission:
#   cd ../../.. && cargo build --release -p tide-bot
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
ENTRY="$(cd "$HERE/.." && pwd)"
ROOT="$(cd "$ENTRY/../.." && pwd)"

BOT="${BOT:-$ROOT/target/release/tide-bot}"
PORT="${PORT:-7600}"
SEED="${SEED:-42}"
COUNT="${COUNT:-200}"
SECS="${SECS:-120}"
THREADS="${THREADS:-2}"
if [ "${FAST:-0}" = "1" ]; then
  COUNT="${COUNT:-20}"
  SECS="${SECS:-15}"
fi

if [ ! -x "$BOT" ]; then
  echo "official bot not found at $BOT" >&2
  echo "build it once: cd \"$ROOT\" && cargo build --release -p tide-bot" >&2
  exit 1
fi

cd "$ENTRY"
./build.sh

tmp="$(mktemp -d)"
srv=""
cleanup() {
  if [ -n "$srv" ] && kill -0 "$srv" 2>/dev/null; then
    kill "$srv" 2>/dev/null || true
    wait "$srv" 2>/dev/null || true
  fi
  rm -rf "$tmp"
}
trap cleanup EXIT

./bin/xenofauna --port "$PORT" --seed "$SEED" >"$tmp/server.log" 2>&1 &
srv=$!

for _ in $(seq 1 30); do
  if ss -uln 2>/dev/null | grep -q ":$PORT "; then
    break
  fi
  if ! kill -0 "$srv" 2>/dev/null; then
    echo "server exited during startup" >&2
    cat "$tmp/server.log" >&2
    exit 1
  fi
  sleep 1
done

if ! ss -uln 2>/dev/null | grep -q ":$PORT "; then
  echo "server did not bind port $PORT within 30 s" >&2
  cat "$tmp/server.log" >&2
  exit 1
fi

status=0
"$BOT" --port "$PORT" --seed "$SEED" --transport udp \
  --mode check --count "$COUNT" --secs "$SECS" --threads "$THREADS" \
  || status=$?

if [ "$status" -ne 0 ]; then
  echo "--- server log ---" >&2
  tail -n 80 "$tmp/server.log" >&2
fi
exit "$status"
