#!/usr/bin/env bash
# Runs in the foreground as a normal user. Gets HOTSPOT_SEED and PORT (default 7000)
# and serves UDP on PORT..PORT+15.
set -euo pipefail
cd "$(dirname "$0")"
export PORT="${PORT:-7000}"
export HOTSPOT_SEED="${HOTSPOT_SEED:-0}"
exec node --max-old-space-size=4096 server.js
