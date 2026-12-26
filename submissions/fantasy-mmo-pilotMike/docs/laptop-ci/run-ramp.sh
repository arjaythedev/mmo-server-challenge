#!/usr/bin/env bash
# Local relative ramp (not an official score). Mirrors ops/bench/drive.sh bot args.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../../../.." && pwd)"
ENTRY="$ROOT/submissions/fantasy-mmo-pilotMike"
OUT="$ENTRY/tmp/perf/laptop-ci"
mkdir -p "$OUT"
BOT="$ROOT/target/release/tide-bot"
which="$1" # fantasy | tidepool

ulimit -n 1000000 2>/dev/null || true
pkill -f 'publish/FantasyPilotMike|target/release/tide-server|/cargo-target/release/tide-server' 2>/dev/null || true
sleep 1

if [[ "$which" == fantasy ]]; then
  name=fantasy-pilotmike
  terrain="$ENTRY/terrain.txt"
  (
    cd "$ENTRY/publish"
    env -i HOME="$HOME" USER="$USER" LOGNAME="$USER" PATH="/usr/local/bin:/usr/bin:/bin" LANG=C.UTF-8 \
      HOTSPOT_SEED=42 PORT=7000 \
      ASPNETCORE_ENVIRONMENT=Production \
      DOTNET_NOLOGO=1 \
      DOTNET_HOSTBUILDER__RELOADCONFIGONCHANGE=false \
      Features__LogTickTelemetry=true \
      ./FantasyPilotMike
  ) > "$OUT/${name}-ramp-server.txt" 2>&1 &
elif [[ "$which" == tidepool ]]; then
  name=tidepool
  terrain="$ROOT/data/tidepool_terrain.txt"
  SRV="$ROOT/target/release/tide-server"
  if [[ ! -x "$SRV" ]]; then
    SRV=/tmp/cursor-sandbox-cache/e272787a0d9583df3d3a18e6185add1c/cargo-target/release/tide-server
  fi
  env -i HOME="$HOME" USER="$USER" LOGNAME="$USER" PATH="/usr/bin:/bin" LANG=C.UTF-8 \
    HOTSPOT_SEED=42 \
    "$SRV" --port 7000 --ports 16 --transport udp --terrain "$terrain" \
    > "$OUT/${name}-ramp-server.txt" 2>&1 &
else
  echo "usage: $0 fantasy|tidepool" >&2
  exit 2
fi
echo $! > "/tmp/${name}-ramp.pid"

READY=0
for _ in $(seq 1 30); do
  if ! kill -0 "$(cat "/tmp/${name}-ramp.pid")" 2>/dev/null; then
    echo "server died"; tail -50 "$OUT/${name}-ramp-server.txt"; exit 1
  fi
  if ss -uln | grep -q ':7000 '; then READY=1; break; fi
  sleep 1
done
[[ "$READY" == 1 ]] || { echo "no bind"; exit 1; }
echo "${name}: bound, starting ramp"

set +e
"$BOT" --port 7000 --seed 42 --transport udp --terrain "$terrain" \
  --mode ramp --start 1000 --step 1000 --step-secs 60 --window 45 --half 500 \
  --out "$OUT/${name}-ramp.json" \
  > "$OUT/${name}-ramp-bot.txt" 2>&1
ec=$?
set -e
echo "exit=$ec" | tee "$OUT/${name}-ramp.exit"

kill "$(cat "/tmp/${name}-ramp.pid")" 2>/dev/null || true
sleep 1
pkill -f 'publish/FantasyPilotMike|tide-server' 2>/dev/null || true
exit "$ec"
