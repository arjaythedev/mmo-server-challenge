#!/usr/bin/env bash
# Submission contract: build everything needed to run the server.
# Runs as a normal user from inside the entry's folder, with a 10-minute limit.
# Works from entry/ (builds the repo's Tidepool) and when copied into a
# submission folder that holds its own Cargo workspace (a fork of Tidepool).
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$HERE"
while [ ! -f "$ROOT/crates/server/Cargo.toml" ]; do
  [ "$ROOT" = / ] && { echo "build.sh: no crates/server/Cargo.toml in $HERE or above it" >&2; exit 1; }
  ROOT="$(dirname "$ROOT")"
done
cd "$ROOT"

# PGO, rule-10 compliant, OPT-IN (PGO=1): the profile is recorded ON THIS
# BOX during this build (#163/#165 precedent, the CL-043 pipeline). The
# trainer: the challenge's own tide-bot against a scratch seed copy.
# DEFAULT OFF because the PGO flow costs TWO full dependency rebuilds (the
# changed RUSTFLAGS invalidate the whole tree) plus the 60s trainer: measured
# 1721s on a loaded 8-core box against the contract's 10-minute limit, a
# total-failure risk. The plain build is one rebuild and fits.
NATIVE="-C target-cpu=native"
PROFDATA_BIN="/usr/bin/llvm-profdata"
PGO_TRAIN="/tmp/stormfall-pgo-$$"
PROF_DIR="$PGO_TRAIN/prof"
PGO_PROFILE="$PGO_TRAIN/merged.profdata"
pgo_ok=0

if [ "${PGO:-0}" = 1 ] && [ -f "$PROFDATA_BIN" ]; then
  echo "pgo: training on-box"
  export RUSTFLAGS="$NATIVE -Cprofile-generate=$PROF_DIR"
  if cargo build --release -p tide-server -p tide-bot &&
     mkdir -p "$PROF_DIR" "$PGO_TRAIN/run" &&
     cp data/tidepool_terrain.txt "$PGO_TRAIN/run/terrain.txt"; then
    (
      cd "$PGO_TRAIN/run"
      export HOTSPOT_SEED=12345
      export PORT=7600
      export LLVM_PROFILE_FILE="$PROF_DIR/feed-%p.profraw"
      exec "$OLDPWD/target/release/tide-server" > server.log 2>&1
    ) &
    SVR=$!
    # the trainer: the challenge's own bot, 400 bots for 60 s — the exact
    # request mix the benchmark drives (the feeds, the moves, the USEs)
    for i in $(seq 1 30); do
      ss -uln | grep -q ":7600" && break
      sleep 1
    done
    ./target/release/tide-bot --port 7600 --seed 12345 \
      --terrain "$PGO_TRAIN/run/terrain.txt" \
      --mode hold --count 400 --secs 60 > /dev/null 2>&1 || true
    kill "$SVR" 2>/dev/null || true
    wait "$SVR" 2>/dev/null || true
    ls "$PROF_DIR"/*.profraw > /dev/null 2>&1 &&
      "$PROFDATA_BIN" merge -output="$PGO_PROFILE" "$PROF_DIR"/*.profraw 2>/dev/null &&
      [ -s "$PGO_PROFILE" ] && pgo_ok=1
  fi
fi

if [ "$pgo_ok" = 1 ] && [ -s "$PGO_PROFILE" ]; then
  echo "pgo: profile recorded on-box; profile-use build"
  export RUSTFLAGS="$NATIVE -Cprofile-use=$PGO_PROFILE"
  cargo build --release -p tide-server
else
  echo "pgo: unavailable; the plain build"
  export RUSTFLAGS="$NATIVE"
  cargo build --release -p tide-server
fi

test -x target/release/tide-server
echo "build ok"
