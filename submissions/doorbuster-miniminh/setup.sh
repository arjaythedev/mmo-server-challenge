#!/usr/bin/env bash
# Optional per-entry system settings, applied on top of ops/tune-linux.sh.
# Raise socket buffer ceilings (128 MiB), backlog, UDP memory, NAPI budget,
# bypass conntrack on UDP game ports 7000..7015, and widen NIC rings.
# NOTE: Preserve AWS ENA's default multi-queue `mq` qdisc (never replace root with single-queue fq!).
set -euo pipefail

sysctl -w \
  net.core.rmem_max=134217728 \
  net.core.wmem_max=134217728 \
  net.core.rmem_default=16777216 \
  net.core.wmem_default=16777216 \
  net.core.optmem_max=262144 \
  net.core.netdev_max_backlog=250000 \
  net.core.netdev_budget=600 \
  net.core.netdev_budget_usecs=8000 \
  net.core.dev_weight=128 \
  net.ipv4.udp_mem="524288 1048576 2097152" \
  >/dev/null 2>&1 || true

# Only bypass conntrack if netfilter/conntrack is ALREADY loaded in the kernel!
# Never run iptables on a clean kernel (it would modprobe ip_tables/nf_conntrack on every packet).
if [ -d /proc/sys/net/netfilter ] && command -v iptables >/dev/null 2>&1; then
  iptables -t raw -C PREROUTING -p udp --dport 7000:7015 -j NOTRACK 2>/dev/null \
    || iptables -t raw -A PREROUTING -p udp --dport 7000:7015 -j NOTRACK 2>/dev/null || true
  iptables -t raw -C OUTPUT -p udp --sport 7000:7015 -j NOTRACK 2>/dev/null \
    || iptables -t raw -A OUTPUT -p udp --sport 7000:7015 -j NOTRACK 2>/dev/null || true
fi

IFACE="$(ip -o route show default 2>/dev/null | awk '{print $5; exit}' || true)"
if [ -n "${IFACE:-}" ] && command -v ethtool >/dev/null 2>&1; then
  ethtool -G "$IFACE" rx 4096 tx 4096 2>/dev/null || true
fi
