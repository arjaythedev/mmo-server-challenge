#!/usr/bin/env bash
# Submission contract: build everything needed to run the server.
# The C view scan (c_src/view_nif.c) is compiled by the :view_nif Mix compiler (mix.exs) into priv/, so it needs gcc.
# Runs as a normal user from inside this folder. Elixir/OTP plus one C file: no Hex dependencies, no network.
set -euo pipefail
cd "$(dirname "$0")"
export MIX_ENV=prod

# Profile-guided NIFs. The profile has to come from this box's own gcc (a profile of another gcc version is
# unusable), so: build the NIFs instrumented, run a short scripted crowd through the real server on loopback
# (pgo/train.exs: its own sockets, no network, under a timeout), then build them again with that profile.
# Any failure, at any step, leaves the plain optimized NIFs and one line saying so. NF_PGO=0 skips all of it.
PRIV=_build/prod/lib/nether_farm/priv
export NF_PGO_DIR="$PWD/_pgo"
pgo_clean() { ! nm -D "$PRIV"/view_nif.so "$PRIV"/send_nif.so 2>/dev/null | grep -q __gcov; }
if [ "${NF_PGO:-1}" != 0 ] && bash pgo/train.sh && pgo_clean; then
  export NF_PGO=use
  echo "build.sh: NIFs built with a profile of $(find "$NF_PGO_DIR" -name '*.gcda' | wc -l) files"
else
  echo "build.sh: profile-guided build skipped, plain optimized NIFs (log: $NF_PGO_DIR.log)"
  unset NF_PGO_DIR
  rm -f "$PRIV"/view_nif.so "$PRIV"/send_nif.so "$PRIV"/.nif_flags
  export NF_PGO=off
fi
mix release nether_farm --overwrite --quiet
# The browser client draws the terrain map (web/world.js loads /data/terrain.txt, which the bridge serves
# from this folder's data/): copy it there when the entry has one, and remove a stale copy when it has not.
if [ -f terrain.txt ]; then
  mkdir -p data
  cp terrain.txt data/terrain.txt
else
  rm -f data/terrain.txt
  rmdir data 2>/dev/null || true
fi
