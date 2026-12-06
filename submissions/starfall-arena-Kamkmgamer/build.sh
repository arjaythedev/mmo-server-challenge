#!/usr/bin/env bash
# Submission contract: build everything needed to run the server.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
cd "$HERE"
cargo build --release -p tide-server -p tide-bridge
