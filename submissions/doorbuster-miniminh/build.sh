#!/usr/bin/env bash
# Submission contract: builds doorbuster-server in release mode tuned for the scoring CPU.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
cd "$HERE"
RUSTFLAGS="${RUSTFLAGS:-} -C target-cpu=native" cargo build --release --locked --bin doorbuster-server
