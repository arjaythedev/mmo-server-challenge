#!/usr/bin/env bash
# Submission contract: runs as a normal user from inside the entry's folder.
# Receives HOTSPOT_SEED (and optional PORT, default 7000). Must accept UDP
# players on ports PORT..PORT+15 within 30 s. Runs in the foreground until killed.
# Like build.sh, works from entry/ and when copied into a fork's submission folder.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$HERE"
while [ ! -f "$ROOT/crates/server/Cargo.toml" ]; do
  [ "$ROOT" = / ] && { echo "run.sh: no crates/server/Cargo.toml in $HERE or above it" >&2; exit 1; }
  ROOT="$(dirname "$ROOT")"
done
# terrain.txt if the game ships one (CI and official runs give the bots the same
# file), otherwise the open map
MAP=none
[ -f "$HERE/terrain.txt" ] && MAP="$HERE/terrain.txt"
cd "$ROOT"
# our tuning; flags given to run.sh come first and win (the server reads a flag's first occurrence)
exec ./target/release/tide-server --port "${PORT:-7000}" --ports 16 --transport udp --terrain "$MAP" "$@" \
  --fan v3 --rx 2 --simd --gso-segs 46 --batch 16 --rx-pace-ms 2 --split chunks --chunks 16 --prefetch --zsort --tx-lean --build-fast --info-table
