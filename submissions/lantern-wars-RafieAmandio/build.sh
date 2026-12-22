#!/usr/bin/env bash
# Builds the Lantern Wars server (Rust, its own Cargo workspace in server/).
set -euo pipefail
cd "$(dirname "$0")/server"
# build.sh runs on the scoring box itself, so tune for its CPU (AVX2/AVX-512 on the
# c6in Intel box instead of baseline x86-64 SSE2).
export RUSTFLAGS="${RUSTFLAGS:--C target-cpu=native}"
cargo build --release --locked
