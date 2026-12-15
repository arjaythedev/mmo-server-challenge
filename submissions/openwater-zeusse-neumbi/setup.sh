#!/usr/bin/env bash
# Optional per-entry sysctl settings, applied on top of ops/tune-linux.sh
# (root, after install/build). sysctl ONLY: raise socket buffer ceilings
# (128 MiB), backlog, UDP memory and NAPI budget while preserving AWS
# ENA's default multi-queue `mq` qdisc untouched.
set -euo pipefail

sysctl -e -w \
  net.core.rmem_max=134217728 \
  net.core.wmem_max=134217728 \
  net.core.rmem_default=16777216 \
  net.core.wmem_default=16777216 \
  net.core.optmem_max=262144 \
  net.core.netdev_max_backlog=250000 \
  net.core.netdev_budget=1200 \
  net.core.netdev_budget_usecs=8000 \
  net.core.dev_weight=128 \
  net.core.dev_weight_tx_bias=2 \
  net.core.netdev_tstamp_prequeue=0 \
  net.ipv4.udp_mem="524288 1048576 2097152" \
  >/dev/null 2>&1 || true
