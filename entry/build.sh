#!/usr/bin/env bash
# Submission contract: build everything needed to run the server.
set -euo pipefail
cd "$(dirname "$0")/.."
cargo build --release -p tide-server
