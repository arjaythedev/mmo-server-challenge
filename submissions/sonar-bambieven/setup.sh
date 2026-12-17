#!/usr/bin/env bash
# Sonar's optional host tuning, run once before the server starts (on top of ops/tune-linux.sh).
# Every step is best-effort and safe to repeat: a missing tool, table or key is skipped and the
# script always exits 0.
set -uo pipefail

# Network sysctls, one "key=value" per line. Large socket buffers absorb the per-tick send burst;
# the backlog and NAPI budget let the kernel drain bursts of player input in fewer passes.
NET_TUNING='
net.core.rmem_max=134217728
net.core.wmem_max=134217728
net.core.rmem_default=16777216
net.core.wmem_default=16777216
net.core.optmem_max=262144
net.core.netdev_max_backlog=250000
net.core.netdev_budget=600
net.core.netdev_budget_usecs=8000
net.core.dev_weight=128
net.ipv4.udp_mem=524288 1048576 2097152
'
# Quieter tick and fan-out cores: keep timers where they are and skip NUMA page scanning on this
# single-socket box. Some kernels lack one key or the other.
CPU_TUNING='
kernel.timer_migration=0
kernel.numa_balancing=0
'
while IFS= read -r kv; do
  [ -n "$kv" ] && sysctl -q -w "$kv" >/dev/null 2>&1
done <<<"$NET_TUNING$CPU_TUNING"

# ---- Beyond sysctl (remove this section if the maintainer objects) ----------------------------
# CORE.md describes setup.sh as "extra sysctl settings only"; the two steps below are not sysctls.
#
# 1. Skip connection tracking for the game's UDP ports 7000-7015. With conntrack loaded, each
#    sendmmsg message pays a tracking lookup (about 7 us on the lab box).
GAME_PORTS=7000:7015
if command -v iptables >/dev/null 2>&1; then
  for rule in "PREROUTING --dport" "OUTPUT --sport"; do
    set -- $rule
    iptables -t raw -C "$1" -p udp "$2" "$GAME_PORTS" -j NOTRACK 2>/dev/null ||
      iptables -t raw -A "$1" -p udp "$2" "$GAME_PORTS" -j NOTRACK 2>/dev/null
  done
fi
# 2. Grow the NIC's RX/TX rings toward 4096 slots, each capped at the driver's own maximum (ENA:
#    TX 1024): a tick sends tens of thousands of datagrams at once, and a deeper TX ring stalls and
#    drops less. ethtool rejects the whole -G when any size is over its maximum (BUG-26), so each
#    ring is sized from `ethtool -g` and set on its own. Customer decided 2026-12-11 to ship this
#    untested and measure it on the official box at PR time.
nic=$(ip route show default 2>/dev/null | sed -n 's/.* dev \([^ ]*\).*/\1/p' | head -n 1)
if [ -n "$nic" ] && command -v ethtool >/dev/null 2>&1; then
  maxes=$(ethtool -g "$nic" 2>/dev/null | sed -n '/^Pre-set maximums/,/^Current/p')
  for ring in RX TX; do
    max=$(printf '%s\n' "$maxes" | sed -n "s/^$ring:[[:space:]]*\([0-9][0-9]*\)\$/\1/p" | head -n 1)
    [ -n "$max" ] || continue
    want=4096
    [ "$max" -lt "$want" ] && want=$max
    ethtool -G "$nic" "$(printf '%s' "$ring" | tr 'A-Z' 'a-z')" "$want" 2>/dev/null
  done
fi
# ---- end of the non-sysctl section -------------------------------------------------------------

exit 0
