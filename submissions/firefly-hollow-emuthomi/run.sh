#!/usr/bin/env bash
# Runs the server in the foreground: UDP on PORT..PORT+15, one worker process per CPU
# (WORKERS overrides), hotspot path from HOTSPOT_SEED.
set -euo pipefail
cd "$(dirname "$0")"
export PORT="${PORT:-7000}"
export HOTSPOT_SEED="${HOTSPOT_SEED:-1}"
exec ./bin/server
