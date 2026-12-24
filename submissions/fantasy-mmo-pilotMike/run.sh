#!/usr/bin/env bash
# Submission contract: runs as a normal user from inside this entry folder.
# Receives HOTSPOT_SEED and optional PORT (default 7000). Binds UDP
# PORT..PORT+15 and stays in the foreground until killed.
# Runs ChristmasKrampus (see ChristmasKrampus/README.md for every knob). The previous
# server runs with run_old.sh.
# Scoring scripts target Ubuntu; on macOS use `dotnet run` against ChristmasKrampus.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
BIN="$HERE/publish/ChristmasKrampus"
if [ ! -x "$BIN" ]; then
  echo "run.sh: missing $BIN (run build.sh first)" >&2
  exit 1
fi
export PORT="${PORT:-7000}"
export HOTSPOT_SEED="${HOTSPOT_SEED:-1}"
# Keep hysteresis at the enter radius: the 150-155 band is not sent, saving far
# STATE records while staying inside CORE's 155 visibility ceiling. Conformance passes.
export KEEP_RADIUS="${KEEP_RADIUS:-150}"

# Scoring run mode: no stats lines, no diagnostic send cost, no runtime diagnostics listener.
unset KRAMPUS_STATS SEND_COST_NS
export DOTNET_CLI_TELEMETRY_OPTOUT=1
export DOTNET_NOLOGO=1
export DOTNET_EnableDiagnostics=0

cd "$HERE/publish"
exec "$BIN"
