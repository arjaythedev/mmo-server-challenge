#!/usr/bin/env bash
# Runs in the foreground with HOTSPOT_SEED and PORT (default 7000); binds PORT..PORT+15.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
# Official A/B runs, one switch each, in this order (all off = the first run: 8 workers, paced):
# export LW_PACE_MS=0      # send each tick at once instead of spread over 40 ms
# export LW_SKIP=1         # a worker two ticks behind skips to catch up
# Not planned:
# export LW_WORKERS=4      # network workers (default: one per vCPU). 4 or 8 only: 16 sockets split unevenly over 5 to 7
# export LW_SPAWN=plan     # spawn away from the hotspot's path (its gain is mostly a warmup effect)
# export LW_REUSEPORT=1    # one socket per worker on every port
# export LW_ZC=1           # zero-copy GSO sends (ours average about 4 KB, too small to gain much)
# export LW_BUSYPOLL=1     # SO_BUSY_POLL 50 us on every socket
MAP=none
[ -f "$HERE/terrain.txt" ] && MAP="$HERE/terrain.txt"
exec "$HERE/server/target/release/lantern-server" --port "${PORT:-7000}" --terrain "$MAP"
