#!/usr/bin/env bash
# Runs as root after ops/tune-linux.sh (docs/CORE.md: extra sysctl settings only).
# tune-linux.sh caps socket buffers at 16 MB; raise the caps so the server's
# 32 MB send buffers (and 16 MB receive buffers) are granted in full.
set -euo pipefail
sysctl -w net.core.rmem_max=67108864
sysctl -w net.core.wmem_max=67108864
