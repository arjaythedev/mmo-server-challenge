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
cargo build --release -p tide-server
