#!/usr/bin/env bash
# Local conformance gate. Builds the server, starts it, runs the official bot
# in check mode, and tears everything down.
#
#   ./scripts/conformance.sh                 full 200-bot, 120 s check
#   FAST=1 ./scripts/conformance.sh          quick 20-bot, 15 s smoke
#   PORT=7601 COUNT=500 SECS=60 ./scripts/conformance.sh
#   BOT_SEED=42 ./scripts/conformance.sh     fixed bot choices for A/B
#   SKIP_BUILD=1 ./scripts/conformance.sh    reuse the existing binary
#   ./scripts/conformance.sh --secs 65 --bot-seed 42
#
# FAST mode is smoke only: short runs leave time-window rows NOT RUN, which the
# official bot treats as a failed check and exits nonzero.
#
# The bot lives in the challenge checkout, not in this submission:
#   cd ../../.. && cargo build --release -p tide-bot
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
ENTRY="$(cd "$HERE/.." && pwd)"
ROOT="$(cd "$ENTRY/../.." && pwd)"

usage() {
  cat <<'EOF'
usage: ./scripts/conformance.sh [--port P] [--seed S] [--bot-seed S]
                                [--count N] [--secs S] [--threads T]
                                [--fast] [--skip-build]

Environment variables PORT, SEED, BOT_SEED, COUNT, SECS, THREADS, FAST and
SKIP_BUILD set the same options.
EOF
}

BOT="${BOT:-$ROOT/target/release/tide-bot}"
PORT="${PORT:-7600}"
SEED="${SEED:-42}"
THREADS="${THREADS:-2}"
COUNT="${COUNT:-}"
SECS="${SECS:-}"
BOT_SEED="${BOT_SEED:-}"
FAST="${FAST:-0}"
SKIP_BUILD="${SKIP_BUILD:-0}"

while [ "$#" -gt 0 ]; do
  case "$1" in
    --port)       PORT="${2:?--port needs a value}"; shift 2 ;;
    --seed)       SEED="${2:?--seed needs a value}"; shift 2 ;;
    --bot-seed)   BOT_SEED="${2:?--bot-seed needs a value}"; shift 2 ;;
    --count)      COUNT="${2:?--count needs a value}"; shift 2 ;;
    --secs)       SECS="${2:?--secs needs a value}"; shift 2 ;;
    --threads)    THREADS="${2:?--threads needs a value}"; shift 2 ;;
    --fast)       FAST=1; shift ;;
    --skip-build) SKIP_BUILD=1; shift ;;
    -h|--help)    usage; exit 0 ;;
    *) echo "unknown argument: $1" >&2; usage >&2; exit 2 ;;
  esac
done

if [ "$FAST" = "1" ]; then
  COUNT="${COUNT:-20}"
  SECS="${SECS:-15}"
else
  COUNT="${COUNT:-200}"
  SECS="${SECS:-120}"
fi

if [ ! -x "$BOT" ]; then
  echo "official bot not found at $BOT" >&2
  echo "build it once: cd \"$ROOT\" && cargo build --release -p tide-bot" >&2
  exit 1
fi

cd "$ENTRY"
if [ "$SKIP_BUILD" != "1" ]; then
  ./build.sh
elif [ ! -x ./bin/xenofauna ]; then
  echo "SKIP_BUILD=1 but ./bin/xenofauna is missing; run ./build.sh first" >&2
  exit 1
fi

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

for _ in $(seq 1 300); do
  if ss -uln 2>/dev/null | grep -q ":$PORT "; then
    break
  fi
  if ! kill -0 "$srv" 2>/dev/null; then
    echo "server exited during startup" >&2
    cat "$tmp/server.log" >&2
    exit 1
  fi
  sleep 0.1
done

if ! ss -uln 2>/dev/null | grep -q ":$PORT "; then
  echo "server did not bind port $PORT within 30 s" >&2
  cat "$tmp/server.log" >&2
  exit 1
fi

bot_args=(
  --port "$PORT" --seed "$SEED" --transport udp
  --mode check --count "$COUNT" --secs "$SECS" --threads "$THREADS"
)
if [ -n "$BOT_SEED" ]; then
  bot_args+=(--bot-seed "$BOT_SEED")
fi

bot_log="$tmp/bot.log"
set +e
"$BOT" "${bot_args[@]}" 2>&1 | tee "$bot_log"
status=${PIPESTATUS[0]}
set -e

if [ "$status" -eq 0 ]; then
  if ! grep -q '^CONFORMANT:' "$bot_log"; then
    echo "missing CONFORMANT line" >&2
    status=1
  elif grep -Eq '^[[:space:]]+(FAIL|NOT RUN)[[:space:]]' "$bot_log"; then
    echo "conformance output contains a FAIL or NOT RUN row" >&2
    status=1
  elif ! grep -q '^odds over the whole run: PASS' "$bot_log"; then
    echo "odds check did not PASS" >&2
    status=1
  fi
fi

if [ "$status" -ne 0 ]; then
  echo "--- server log ---" >&2
  tail -n 80 "$tmp/server.log" >&2
fi
exit "$status"
