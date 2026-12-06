#!/usr/bin/env bash
# Starts the server in the foreground on UDP ports PORT..PORT+15.
# Receives HOTSPOT_SEED and PORT (default 7000).
set -euo pipefail
cd "$(dirname "$0")"
exec ./bin/starfall-server --port "${PORT:-7000}" --ports 16 --terrain terrain.txt
