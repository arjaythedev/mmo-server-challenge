#!/usr/bin/env bash
# Submission contract: receives FRENZY_SEED, must accept connections on
# ports 7000-7015 within 30 s. Runs until killed.
set -euo pipefail
cd "$(dirname "$0")/.."
exec ./target/release/tide-server --port "${PORT:-7000}" --ports 16
