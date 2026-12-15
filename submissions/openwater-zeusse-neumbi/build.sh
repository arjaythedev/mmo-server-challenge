#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
# The scoring box builds and runs on the same instance type
# (c6in.2xlarge): tune for its Ice Lake CPU.
RUSTFLAGS="${RUSTFLAGS:-} -C target-cpu=native" cargo build --release --locked -p tide-server
