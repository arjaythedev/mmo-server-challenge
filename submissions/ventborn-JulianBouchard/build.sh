#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
RUSTFLAGS="-C target-cpu=${TARGET_CPU:-native}" cargo build --release --locked --bin ventborn-server
