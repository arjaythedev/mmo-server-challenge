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
# the browser client's game library is committed; check it against the pinned checksum
"$HERE/tools/fetch-phaser.sh"
cd "$ROOT"
# the build runs on the scoring box itself, so use all of its CPU (AVX-512 on
# the c6in's Ice Lake); RUSTFLAGS from the environment wins
export RUSTFLAGS="${RUSTFLAGS:--C target-cpu=native}"
cargo build --release -p tide-server
