#!/usr/bin/env bash
# Submission contract: build everything needed to run the server.
# The C view scan (c_src/view_nif.c) is compiled by the :view_nif Mix compiler (mix.exs) into priv/, so it needs gcc.
# Runs as a normal user from inside this folder. Elixir/OTP plus one C file: no Hex dependencies, no network.
set -euo pipefail
cd "$(dirname "$0")"
export MIX_ENV=prod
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
