#!/usr/bin/env bash
# Builds the repo-root tide-bot and tide-bridge in sml-dev into the sml-target volume (/target/release).
set -euo pipefail
exec "$(dirname "$0")/run.sh" cargo build --release --locked --manifest-path /repo/Cargo.toml -p tide-bot -p tide-bridge
