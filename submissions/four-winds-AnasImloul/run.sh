#!/usr/bin/env bash
# Runs the server in the foreground on UDP PORT..PORT+15 (default 7000).
# Receives HOTSPOT_SEED. Loads terrain.txt from this folder if there is one.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
TERRAIN=none
[ -f "$HERE/terrain.txt" ] && TERRAIN="$HERE/terrain.txt"
PLACES=none
[ -f "$HERE/data/places.json" ] && PLACES="$HERE/data/places.json"
BIN="$HERE/target/release/mmo-server"
[ -x "$HERE/target/pgo/release/mmo-server" ] && BIN="$HERE/target/pgo/release/mmo-server"
exec "$BIN" --port "${PORT:-7000}" --ports 16 --terrain "$TERRAIN" --places "$PLACES"
