#!/usr/bin/env bash
# Optional per-entry system settings, applied on top of ops/tune-linux.sh.
# Raise socket buffer ceilings so SO_SNDBUF / SO_RCVBUF = 64 MiB are honored.
set -euo pipefail
sysctl -w net.core.rmem_max=67108864 net.core.wmem_max=67108864 >/dev/null 2>&1 || true
