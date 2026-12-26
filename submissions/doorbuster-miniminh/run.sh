#!/usr/bin/env bash
# Submission contract: runs doorbuster-server in the foreground on UDP ports PORT..PORT+15.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
cd "$HERE"
MAP="$HERE/terrain.txt"
exec ./target/release/doorbuster-server --port "${PORT:-7000}" --ports 16 --terrain "$MAP"
