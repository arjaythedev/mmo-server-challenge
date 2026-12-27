#!/usr/bin/env bash
# Submission contract: build everything needed to run the server.
# Runs as a normal user from inside the entry's folder, with a 10-minute limit.
# Works from entry/ (builds the Sonar server) and when copied into a
# submission folder that holds its own Cargo workspace .
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$HERE"
while [ ! -f "$ROOT/crates/server/Cargo.toml" ]; do
  [ "$ROOT" = / ] && { echo "build.sh: no crates/server/Cargo.toml in $HERE or above it" >&2; exit 1; }
  ROOT="$(dirname "$ROOT")"
done
cd "$ROOT"
# Tuned for the CPU it runs on: the scoring box builds its own binary, so `native` is the box's own
# CPU (D30: fan-out CPU -1.4% on the dev box, byte-identical output). SONAR_TARGET_CPU overrides it
# (e.g. `broadwell` for a binary copied to the lab box, `x86-64` for a portable one). If the tuned
# build fails for any reason, the portable build still runs.
CPU="${SONAR_TARGET_CPU:-native}"
if ! RUSTFLAGS="${RUSTFLAGS:-} -C target-cpu=$CPU" cargo build --release -p sonar-server; then
  echo "build.sh: the target-cpu=$CPU build failed; building for the x86-64 baseline" >&2
  cargo build --release -p sonar-server
fi
