#!/usr/bin/env bash
# Previous scoring script (FantasyPilotMike), kept for comparison runs. Build it with build_old.sh.
# Submission contract: runs as a normal user from inside this entry folder.
# Receives HOTSPOT_SEED and optional PORT (default 7000). Binds UDP
# PORT..PORT+15 and stays in the foreground until killed.
# Scoring scripts target Ubuntu; on macOS use `dotnet run` / the launch profile.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
BIN="$HERE/publish-old/FantasyPilotMike"
if [ ! -x "$BIN" ]; then
  echo "run_old.sh: missing $BIN (run build_old.sh first)" >&2
  exit 1
fi
export PORT="${PORT:-7000}"
export HOTSPOT_SEED="${HOTSPOT_SEED:-1}"
# Keep hysteresis at the enter radius: the 150-155 band is not sent, saving ~6% of far
# STATE records while staying inside CORE's 155 visibility ceiling. Conformance passes.
export KEEP_RADIUS="${KEEP_RADIUS:-150}"

# Scoring/Production run mode: no tick telemetry, no stdout stats lines, no OTLP export, no runtime
# diagnostics listener, and no config-file reload watcher.
export DOTNET_ENVIRONMENT=Production
export ASPNETCORE_ENVIRONMENT=Production
export Features__LogTickTelemetry=false
export STDOUT_STATS=0
export DOTNET_CLI_TELEMETRY_OPTOUT=1
export DOTNET_NOLOGO=1
export DOTNET_HOSTBUILDER__RELOADCONFIGONCHANGE=false
export DOTNET_EnableDiagnostics=0
unset OTEL_EXPORTER_OTLP_ENDPOINT

cd "$HERE/publish-old"
exec "$BIN"
