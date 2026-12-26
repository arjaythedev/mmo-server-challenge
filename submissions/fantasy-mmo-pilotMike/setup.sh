#!/usr/bin/env bash
# Extra sysctls, applied as root after ops/tune-linux.sh. The rules allow sysctl only here,
# so no qdisc, ethtool, iptables, or IRQ changes (the ENA root mq must stay multi-queue).
# Each key is applied on its own: one the kernel lacks is skipped, never fatal.
set -uo pipefail

apply() {
  sysctl -w "$1" >/dev/null 2>&1 || echo "setup.sh: skipped $1" >&2
}

# Socket buffers: the server asks for 8 MiB send and 4 MiB receive per port.
apply net.core.rmem_max=134217728
apply net.core.wmem_max=134217728
apply net.core.rmem_default=16777216
apply net.core.wmem_default=16777216
# sendmmsg control data (UDP_SEGMENT cmsg) and ancillary memory.
apply net.core.optmem_max=262144
# Ingress/egress softirq headroom for ~1M packets/s.
apply net.core.netdev_max_backlog=250000
apply net.core.netdev_budget=600
apply net.core.netdev_budget_usecs=8000
apply net.core.dev_weight=128
apply "net.ipv4.udp_mem=524288 1048576 2097152"
# Keep the tick thread off swap and off NUMA balancing page-fault scans.
apply vm.swappiness=1
apply kernel.numa_balancing=0
# Do not group threads by login session; plain per-thread fairness for the sim and egress threads.
apply kernel.sched_autogroup_enabled=0
exit 0
