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
# The terrain map: if the submission ships terrain.txt next to run.sh (also the
# file CI and official runs give the bots), load it; otherwise the open map.
TERRAIN=()
[ -f "$HERE/terrain.txt" ] && TERRAIN=(--terrain "$HERE/terrain.txt")
cd "$ROOT"
# malloc on transparent huge pages (glibc >= 2.35; ignored where unsupported): fewer TLB misses in the
# fan-out, -2.2% server cores in live holds with no change in tick tails (D30 row 17)
export GLIBC_TUNABLES="${GLIBC_TUNABLES:+$GLIBC_TUNABLES:}glibc.malloc.hugetlb=1"
exec ./target/release/sonar-server --port "${PORT:-7000}" --ports 16 --transport udp --senders 4 ${TERRAIN[@]+"${TERRAIN[@]}"}
