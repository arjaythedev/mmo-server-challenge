#!/usr/bin/env bash
# Short ramp for Rider/dotTrace around the ~9k→10k cliff.
# Default: bot only — start FantasyPilotMike under Rider Timeline, then run this.
#
#   # In Rider: Timeline profile (not Sampling) → Launch or Attach to FantasyPilotMike
#   # Env: PORT=7000 HOTSPOT_SEED=42 ASPNETCORE_ENVIRONMENT=Production
#   #      DOTNET_HOSTBUILDER__RELOADCONFIGONCHANGE=false
#   ./docs/laptop-ci/run-ramp-profile.sh
#
# Optional: start the publish binary yourself for Attach (PID printed):
#   ./docs/laptop-ci/run-ramp-profile.sh --start-server
#
# Override load shape:
#   START=7500 STEP=500 STEP_SECS=60 ./docs/laptop-ci/run-ramp-profile.sh
# Bot logs land in tmp/perf/laptop-ci/ (gitignored). See PerformancePlan.md (active) / docs/PerformancePlan-v1.md.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../../../.." && pwd)"
ENTRY="$ROOT/submissions/fantasy-mmo-pilotMike"
OUT="$ENTRY/tmp/perf/laptop-ci"
mkdir -p "$OUT"
BOT="${BOT:-$ROOT/target/release/tide-bot}"
terrain="$ENTRY/terrain.txt"

START="${START:-8000}"
STEP="${STEP:-500}"
STEP_SECS="${STEP_SECS:-60}"
WINDOW="${WINDOW:-45}"
HALF="${HALF:-500}"
MAX="${MAX:-10000}"
PORT="${PORT:-7000}"
SEED="${HOTSPOT_SEED:-42}"

start_server=0
wait_attach=0
for arg in "$@"; do
  case "$arg" in
    --start-server) start_server=1 ;;
    --wait-attach) wait_attach=1 ;;
    -h|--help)
      sed -n '2,18p' "$0"
      exit 0
      ;;
    *)
      echo "unknown arg: $arg (try --help)" >&2
      exit 2
      ;;
  esac
done

if [[ ! -x "$BOT" ]]; then
  echo "missing tide-bot at $BOT (build the Rust bot first)" >&2
  exit 1
fi

ulimit -n 1000000 2>/dev/null || true

name=fantasy-pilotmike-profile
server_pid=""

cleanup() {
  if [[ -n "$server_pid" ]] && kill -0 "$server_pid" 2>/dev/null; then
    kill "$server_pid" 2>/dev/null || true
    sleep 1
  fi
}
trap cleanup EXIT

if [[ "$start_server" == 1 ]]; then
  pkill -f 'publish/FantasyPilotMike' 2>/dev/null || true
  sleep 1
  (
    cd "$ENTRY/publish"
    env -i HOME="$HOME" USER="$USER" LOGNAME="$USER" PATH="/usr/local/bin:/usr/bin:/bin" LANG=C.UTF-8 \
      HOTSPOT_SEED="$SEED" PORT="$PORT" \
      ASPNETCORE_ENVIRONMENT=Production \
      DOTNET_NOLOGO=1 \
      DOTNET_HOSTBUILDER__RELOADCONFIGONCHANGE=false \
      Features__LogTickTelemetry=true \
      ./FantasyPilotMike
  ) > "$OUT/${name}-server.txt" 2>&1 &
  server_pid=$!
  echo "$server_pid" > "/tmp/${name}.pid"
  echo "server pid=$server_pid — Attach Timeline in Rider, then continue"
  wait_attach=1
fi

READY=0
for _ in $(seq 1 60); do
  if ss -uln | grep -q ":${PORT} "; then READY=1; break; fi
  sleep 1
done
if [[ "$READY" != 1 ]]; then
  echo "UDP :${PORT} not bound. Launch/attach FantasyPilotMike in Rider first (or pass --start-server)." >&2
  exit 1
fi

echo "bound on :${PORT}"
echo "ramp: start=${START} step=${STEP} step-secs=${STEP_SECS} window=${WINDOW} half=${HALF} max=${MAX} seed=${SEED}"
echo "timeline tip: start recording near the cliff (~${START}+); Sampling averages away the fail window"
echo "expected steps: ${START} .. ${MAX} (then half-step on first fail)"

if [[ "$wait_attach" == 1 ]]; then
  read -r -p "Press Enter when Timeline is recording (or attached)... " _
fi

set +e
"$BOT" --port "$PORT" --seed "$SEED" --transport udp --terrain "$terrain" \
  --mode ramp --start "$START" --step "$STEP" --step-secs "$STEP_SECS" \
  --window "$WINDOW" --half "$HALF" --max "$MAX" \
  --out "$OUT/${name}-ramp.json" \
  > "$OUT/${name}-ramp-bot.txt" 2>&1
ec=$?
set -e
echo "exit=$ec" | tee "$OUT/${name}-ramp.exit"
echo "bot log: $OUT/${name}-ramp-bot.txt"
echo "json:    $OUT/${name}-ramp.json"
exit "$ec"
