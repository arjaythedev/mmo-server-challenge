#!/usr/bin/env bash
# Submission contract: runs as a normal user from inside this entry folder.
# Receives HOTSPOT_SEED and optional PORT (default 7000). Binds UDP
# PORT..PORT+15 and stays in the foreground until killed.
# Scoring scripts target Ubuntu; on macOS use `dotnet run` / the launch profile.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
BIN="$HERE/publish/FantasyPilotMike"
if [ ! -x "$BIN" ]; then
  echo "run.sh: missing $BIN (run build.sh first)" >&2
  exit 1
fi
export PORT="${PORT:-7000}"
export HOTSPOT_SEED="${HOTSPOT_SEED:-1}"
cd "$HERE/publish"
exec "$BIN"
