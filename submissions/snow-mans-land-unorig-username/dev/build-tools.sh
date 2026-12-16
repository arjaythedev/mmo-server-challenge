#!/usr/bin/env bash
# Builds the repo-root tide-bot and tide-bridge in sml-dev into the target volume (/target/release).
# SML_TARGET names that Docker volume (default sml-target); give each worktree its own so parallel builds never clobber each other.
set -euo pipefail
exec "$(dirname "$0")/run.sh" cargo build --release --locked --manifest-path /repo/Cargo.toml -p tide-bot -p tide-bridge
