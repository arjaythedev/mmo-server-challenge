#!/usr/bin/env bash
# Start the server in the foreground: UDP on PORT..PORT+15 (default 7000),
# hotspot path from HOTSPOT_SEED.
set -euo pipefail
cd "$(dirname "$0")"
exec ./target/release/starfall-server --port "${PORT:-7000}" --ports 16
