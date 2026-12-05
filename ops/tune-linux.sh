#!/usr/bin/env bash
# Official box setup for the Tidepool MMO challenge (Ubuntu 24.04).
# Run as root on the game server AND on every load-generator machine.
#
# - File descriptors: 1,000,000 everywhere they're limited (kernel, PAM
#   sessions, systemd services), so the challenge is about simulation and
#   fan-out, not about working around socket limits.
# - Network: deep accept/SYN/netdev queues, big socket buffers, wide ephemeral
#   port range (for load generators), conntrack sized for 1M flows.
set -euo pipefail
[ "$(id -u)" -eq 0 ] || { echo "run as root"; exit 1; }

NOFILE=1000000

# --- kernel-wide fd limits (nr_open must be >= any per-process hard limit)
cat > /etc/sysctl.d/90-tidepool.conf <<SYSCTL
fs.file-max = 4000000
fs.nr_open = 1048576

net.core.somaxconn = 65535
net.core.netdev_max_backlog = 250000
net.ipv4.tcp_max_syn_backlog = 65535
net.ipv4.tcp_syncookies = 1

net.core.rmem_max = 16777216
# per-socket send buffers capped at 1 MB so a few thousand stalled clients
# cannot exhaust a 15 GB box (tcp_mem is in 4 KB pages: max ~6 GB total)
net.core.wmem_max = 16777216
net.ipv4.tcp_rmem = 4096 87380 6291456
net.ipv4.tcp_wmem = 4096 65536 1048576
net.ipv4.tcp_mem = 393216 786432 1572864
# UDP transport: room for the server's 16 MB socket buffers and tens of
# thousands of client sockets on a load generator (4 KB pages: up to ~4 GB)
net.ipv4.udp_mem = 262144 524288 1048576

net.ipv4.ip_local_port_range = 1024 65535
net.ipv4.tcp_tw_reuse = 1
net.ipv4.tcp_fin_timeout = 15
net.ipv4.tcp_slow_start_after_idle = 0
SYSCTL
# Don't load connection tracking just for us (it costs every packet). If something
# else already loaded it, make sure its table is big enough for 1M connections.
if [ -d /proc/sys/net/netfilter ]; then
  echo "net.netfilter.nf_conntrack_max = 2097152" > /etc/sysctl.d/91-tidepool-conntrack.conf
fi
sysctl --system >/dev/null

# --- per-user limits for login sessions (ulimit -n)
cat > /etc/security/limits.d/90-tidepool.conf <<LIMITS
*    soft nofile $NOFILE
*    hard nofile $NOFILE
root soft nofile $NOFILE
root hard nofile $NOFILE
LIMITS
for f in /etc/pam.d/common-session /etc/pam.d/common-session-noninteractive; do
  grep -q pam_limits.so "$f" 2>/dev/null || echo "session required pam_limits.so" >> "$f"
done

# --- systemd services and user sessions
mkdir -p /etc/systemd/system.conf.d /etc/systemd/user.conf.d
printf '[Manager]\nDefaultLimitNOFILE=%s:%s\n' "$NOFILE" "$NOFILE" > /etc/systemd/system.conf.d/90-tidepool.conf
printf '[Manager]\nDefaultLimitNOFILE=%s:%s\n' "$NOFILE" "$NOFILE" > /etc/systemd/user.conf.d/90-tidepool.conf
systemctl daemon-reexec

# --- spread packet processing across cores (RPS/RFS). Cloud VMs often have a
# single-queue NIC (e.g. virtio_net with 1 combined channel), so every packet's
# softirq work lands on one core. On the reference box this one setting raised
# the score from 5,000 to 6,000 players. These live in /sys, so they reset on
# reboot: run this script again after a reboot.
ncpu=$(nproc)
mask=$(printf '%x' $(( (1 << ncpu) - 1 )))
echo 32768 > /proc/sys/net/core/rps_sock_flow_entries
for dev in /sys/class/net/*; do
  [ "$(basename "$dev")" = lo ] && continue
  nq=$(ls -d "$dev"/queues/rx-* 2>/dev/null | wc -l)
  [ "$nq" -gt 0 ] || continue
  # A NIC with a queue per core already spreads the work in hardware; RPS on
  # top only adds cross-core interrupts (on AWS c6in it cost a full step).
  if [ "$nq" -ge "$ncpu" ]; then on=0; else on=1; fi
  for q in "$dev"/queues/rx-*; do
    if [ $on = 1 ]; then
      echo "$mask" > "$q/rps_cpus" 2>/dev/null || true
      echo $(( 32768 / nq )) > "$q/rps_flow_cnt" 2>/dev/null || true
    else
      echo 0 > "$q/rps_cpus" 2>/dev/null || true
      echo 0 > "$q/rps_flow_cnt" 2>/dev/null || true
    fi
  done
done

# conntrack hash table size (must be set as a module parameter)
if [ -w /sys/module/nf_conntrack/parameters/hashsize ]; then
  echo 524288 > /sys/module/nf_conntrack/parameters/hashsize
fi

echo "done. new shells get: ulimit -n = $(su -s /bin/bash -c 'ulimit -n' nobody 2>/dev/null || echo "$NOFILE (log in again)")"
echo "kernel: fs.nr_open=$(sysctl -n fs.nr_open) fs.file-max=$(sysctl -n fs.file-max) somaxconn=$(sysctl -n net.core.somaxconn)"
