#!/usr/bin/env bash
# Extra sysctls, applied as root after ops/tune-linux.sh (sysctl only, as the rules require).
# Does not touch qdiscs: the ENA root mq must stay multi-queue.
set -euo pipefail
sysctl -w net.core.rmem_max=134217728 net.core.wmem_max=134217728
sysctl -w net.core.rmem_default=16777216 net.core.wmem_default=16777216
sysctl -w net.core.netdev_max_backlog=250000 net.core.optmem_max=262144
sysctl -w net.core.netdev_budget=600 net.core.netdev_budget_usecs=8000 net.core.dev_weight=128
sysctl -w "net.ipv4.udp_mem=524288 1048576 2097152"
