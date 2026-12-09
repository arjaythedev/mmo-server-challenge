#!/usr/bin/env bash
# Reproducible local benchmark. Builds the server, starts it with telemetry,
# runs the official bot in check mode, archives the run, and tears down.
#
#   ./scripts/bench.sh
#   ./scripts/bench.sh --count 200 --secs 120 --threads 2 --port 7620
#   ./scripts/bench.sh --count 20 --secs 20 --no-telemetry
#
# The bot lives in the challenge checkout, not in this submission:
#   cd ../../.. && cargo build --release -p tide-bot
#
# Every run is archived in bench-results/<UTC timestamp>_<short sha>/ with
# manifest.json, bot.txt and (when telemetry is on) metrics-before.txt,
# metrics-after.txt and the server's JSON dump in server.log.
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
ENTRY="$(cd "$HERE/.." && pwd)"
ROOT="$(cd "$ENTRY/../.." && pwd)"

BOT="${BOT:-$ROOT/target/release/tide-bot}"
COUNT=200
SECS=120
THREADS=2
PORT=7620
METRICS="127.0.0.1:6060"
SEED=42
TELEMETRY=1
HEARTBEAT="5s"

usage() {
  cat <<'EOF'
usage: ./scripts/bench.sh [--count N] [--secs S] [--threads T] [--port P]
                          [--metrics ADDR] [--seed S] [--no-telemetry]

  --count N       players (default 200)
  --secs S        judged seconds (default 120)
  --threads T     load-generator threads (default 2)
  --port P        first UDP port (default 7620)
  --metrics ADDR  metrics listener address (default 127.0.0.1:6060)
  --seed S        server/hotspot seed (default 42)
  --no-telemetry  no HTTP listener, no heartbeat, no metrics files
EOF
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --count)       COUNT="${2:?--count needs a value}"; shift 2 ;;
    --secs)        SECS="${2:?--secs needs a value}"; shift 2 ;;
    --threads)     THREADS="${2:?--threads needs a value}"; shift 2 ;;
    --port)        PORT="${2:?--port needs a value}"; shift 2 ;;
    --metrics)     METRICS="${2:?--metrics needs a value}"; shift 2 ;;
    --seed)        SEED="${2:?--seed needs a value}"; shift 2 ;;
    --no-telemetry) TELEMETRY=0; shift ;;
    -h|--help)     usage; exit 0 ;;
    *) echo "unknown argument: $1" >&2; usage >&2; exit 2 ;;
  esac
done

if [ ! -x "$BOT" ]; then
  echo "official bot not found at $BOT" >&2
  echo "build it once: cd \"$ROOT\" && cargo build --release -p tide-bot" >&2
  exit 1
fi

cd "$ENTRY"
./build.sh

stamp="$(date -u +%Y%m%dT%H%M%SZ)"
sha="$(git -C "$ENTRY" rev-parse --short HEAD 2>/dev/null || echo unknown)"
run="bench-results/${stamp}_${sha}"
mkdir -p "$run"

iso_stamp="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
go_version="$(go version 2>/dev/null || echo unknown)"
cpu_model="$(awk -F': ' '/^model name/{print $2; exit}' /proc/cpuinfo 2>/dev/null || true)"
if [ -z "$cpu_model" ]; then
  cpu_model="$(lscpu 2>/dev/null | awk -F: '/^Model name/{sub(/^[ \t]+/, "", $2); print $2; exit}' || true)"
fi
[ -n "$cpu_model" ] || cpu_model="unknown"
nproc="$(nproc 2>/dev/null || echo unknown)"
mem_total="$(awk '/^MemTotal:/{print $2" "$3; exit}' /proc/meminfo 2>/dev/null || true)"
[ -n "$mem_total" ] || mem_total="unknown"
gomaxprocs="${GOMAXPROCS:-$nproc}"

json_escape() {
  printf '%s' "$1" | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g' -e 's/\t/ /g'
}

if [ "$TELEMETRY" -eq 1 ]; then
  metrics_json="\"$(json_escape "$METRICS")\""
  heartbeat_json="\"$HEARTBEAT\""
else
  metrics_json="null"
  heartbeat_json="null"
fi

cat >"$run/manifest.json" <<EOF
{
  "timestamp": "$iso_stamp",
  "git_sha": "$sha",
  "go_version": "$(json_escape "$go_version")",
  "seed": $SEED,
  "count": $COUNT,
  "secs": $SECS,
  "threads": $THREADS,
  "port": $PORT,
  "metrics": $metrics_json,
  "heartbeat": $heartbeat_json,
  "cpu_model": "$(json_escape "$cpu_model")",
  "nproc": $nproc,
  "memory_total": "$(json_escape "$mem_total")",
  "gomaxprocs": $gomaxprocs
}
EOF

srv=""
cleanup() {
  if [ -n "$srv" ] && kill -0 "$srv" 2>/dev/null; then
    kill -TERM "$srv" 2>/dev/null || true
    for _ in $(seq 1 50); do
      kill -0 "$srv" 2>/dev/null || break
      sleep 0.1
    done
    if kill -0 "$srv" 2>/dev/null; then
      kill -KILL "$srv" 2>/dev/null || true
    fi
    wait "$srv" 2>/dev/null || true
  fi
}
trap cleanup EXIT

if [ "$TELEMETRY" -eq 1 ]; then
  export XF_METRICS="$METRICS"
  export XF_HEARTBEAT="$HEARTBEAT"
else
  unset XF_METRICS XF_HEARTBEAT || true
fi

echo "bench: run $run (seed $SEED, $COUNT bots, $SECS s, $THREADS threads, port $PORT)"
./bin/xenofauna --port "$PORT" --seed "$SEED" >"$run/server.log" 2>&1 &
srv=$!

for _ in $(seq 1 30); do
  if ss -uln 2>/dev/null | grep -q ":$PORT "; then
    break
  fi
  if ! kill -0 "$srv" 2>/dev/null; then
    echo "server exited during startup" >&2
    cat "$run/server.log" >&2
    exit 1
  fi
  sleep 1
done

if ! ss -uln 2>/dev/null | grep -q ":$PORT "; then
  echo "server did not bind port $PORT within 30 s" >&2
  cat "$run/server.log" >&2
  exit 1
fi

if [ "$TELEMETRY" -eq 1 ]; then
  ready=0
  for _ in $(seq 1 20); do
    if curl -sf --max-time 1 "http://$METRICS/metrics" -o "$run/metrics-before.txt"; then
      ready=1
      break
    fi
    if ! kill -0 "$srv" 2>/dev/null; then
      echo "server exited while waiting for metrics at $METRICS" >&2
      cat "$run/server.log" >&2
      exit 1
    fi
    sleep 0.5
  done
  if [ "$ready" -ne 1 ]; then
    echo "metrics endpoint http://$METRICS/metrics not ready within 10 s" >&2
    echo "is the server built with XF_METRICS support?" >&2
    cat "$run/server.log" >&2
    exit 1
  fi
fi

set +e
"$BOT" --port "$PORT" --seed "$SEED" --transport udp \
  --mode check --count "$COUNT" --secs "$SECS" --threads "$THREADS" \
  2>&1 | tee "$run/bot.txt"
status=${PIPESTATUS[0]}
set -e

if [ "$TELEMETRY" -eq 1 ]; then
  if ! curl -sf --max-time 2 "http://$METRICS/metrics" -o "$run/metrics-after.txt"; then
    echo "metrics endpoint http://$METRICS/metrics did not answer after the run" >&2
    cat "$run/server.log" >&2
    exit 1
  fi
  # The JSON snapshot goes to the server's stderr (server.log). Give it time to
  # flush before SIGTERM, never SIGKILL first.
  kill -USR1 "$srv" 2>/dev/null || true
  sleep 0.5
fi

cleanup
srv=""

summary="$(grep -E 'players \| .*tick jitter' "$run/bot.txt" | tail -n 1 || true)"
echo
echo "artifacts: $ENTRY/$run"
[ -n "$summary" ] && echo "bot: $summary"
echo "exit status: $status"
exit "$status"
