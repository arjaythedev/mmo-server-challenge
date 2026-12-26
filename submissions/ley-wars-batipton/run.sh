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
# The terrain map: a submission ships it as terrain.txt next to run.sh, which is
# also the file CI and official runs give the bots. Tidepool's lives in data/.
MAP="$ROOT/data/tidepool_terrain.txt"
[ -f "$HERE/terrain.txt" ] && MAP="$HERE/terrain.txt"
cd "$ROOT"
exec ./target/release/tide-server --port "${PORT:-7000}" --ports 16 --transport udp --pace-ms 30 --terrain "$MAP"
