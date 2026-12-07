#!/usr/bin/env bash
# Build the Starfall Meadow server. Runs as a normal user from this folder.
# The scoring box builds and runs the binary, so tune it for this CPU.
set -euo pipefail
cd "$(dirname "$0")"
RUSTFLAGS="${RUSTFLAGS:-} -C target-cpu=native" cargo build --release --locked
