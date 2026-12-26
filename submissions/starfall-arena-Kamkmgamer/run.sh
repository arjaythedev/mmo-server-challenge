#!/usr/bin/env bash
# Runs Starfall Arena in the foreground on UDP ports PORT..PORT+15.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
cd "$HERE"
exec ./target/release/tide-server --port "${PORT:-7000}" --ports 16 --transport udp
