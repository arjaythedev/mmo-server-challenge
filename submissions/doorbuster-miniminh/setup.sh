#!/usr/bin/env bash
# Optional per-entry system settings, applied on top of ops/tune-linux.sh.
# Raise socket buffer ceilings (64 MiB), UDP memory ceiling, cmsg optmem, and NAPI budget.
set -euo pipefail
sysctl -w \
  net.core.rmem_max=67108864 \
  net.core.wmem_max=67108864 \
  net.core.optmem_max=65536 \
  net.core.netdev_budget=600 \
  net.core.netdev_budget_usecs=8000 \
  net.ipv4.udp_mem="524288 1048576 2097152" \
  >/dev/null 2>&1 || true
