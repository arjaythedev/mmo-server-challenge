#!/usr/bin/env bash
# Submission contract: receives HOTSPOT_SEED (and optional PORT, default 7000).
# Must accept UDP players on ports PORT..PORT+15 within 30 s. Runs until killed.
set -euo pipefail
cd "$(dirname "$0")/.."
exec ./target/release/tide-server --port "${PORT:-7000}" --ports 16 --transport udp
