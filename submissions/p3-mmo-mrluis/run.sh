#!/usr/bin/env bash
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
cd "$HERE"
# terrain.txt (the hotspot pads, tools/gen_terrain.py); official runs give the
# bots the same file
TERRAIN=()
[ -f "$HERE/terrain.txt" ] && TERRAIN=(--terrain "$HERE/terrain.txt")
exec "$HERE/bin/p3-mmo" --port "${PORT:-7000}" --ports 16 "${TERRAIN[@]}"
