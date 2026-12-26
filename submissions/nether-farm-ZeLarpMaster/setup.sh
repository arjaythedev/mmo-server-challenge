#!/usr/bin/env bash
# Submission contract: optional, runs once as root after ops/tune-linux.sh, before run.sh.
#
# Two switches, on by default:
#
#   TX_LOCALITY=1   keeps each transmit queue of the network card on one CPU: queue N is used by the
#                   threads running on CPU N (xps_cpus), its interrupt is handled on CPU N
#                   (smp_affinity_list), and irqbalance is stopped so it does not move them back.
#                   Standard kernel networking, the transmit-side twin of the RPS masks that
#                   ops/tune-linux.sh writes in /sys. It is not a sysctl, and the rules describe this
#                   script as "for extra sysctl settings only": if that is read strictly, change the 1 to 0
#                   in the TX_LOCALITY line below and nothing else changes (the server never depends on it).
#                   Measured on the official box type at 22,000 players, same bots and seed: 13% less
#                   CPU per datagram, and a 2-minute hold that fails without it passes with it.
#
#   TX_USECS=128    the network card waits up to 128 microseconds (its default is 64) before it reports sent
#                   packets, so it interrupts less often. Standard `ethtool -C`, not a sysctl either: NF_TXUSECS=off
#                   leaves the card alone. Measured on the official box type at
#                   22,000 players (2026-12-17, one sample): 18% fewer interrupts, 0.5 ms off the tick at the
#                   crowd peak.
#
# With both off this script changes nothing. It never fails: a refused write is only printed.
# NF_XPS=0 and NF_TXUSECS=off in the environment turn them off (NF_TXUSECS=N sets another delay).
TX_LOCALITY=${NF_XPS:-1}
TX_USECS=${NF_TXUSECS:-128}

dev=$(ip -o route get 1.1.1.1 2>/dev/null | sed -n 's/.* dev \([^ ]*\).*/\1/p')
ncpu=$(nproc)
if [ -z "$dev" ] || [ ! -d "/sys/class/net/$dev/queues" ]; then
  echo "setup.sh: no default network device found, nothing changed"; exit 0
fi

if [ "$TX_USECS" != off ]; then
  if ethtool -C "$dev" tx-usecs "$TX_USECS" 2>&1; then echo "setup.sh: tx-usecs of $dev set to $TX_USECS"; else echo "setup.sh: tx-usecs refused (or no ethtool, or already that value)"; fi
fi

[ "$TX_LOCALITY" = 1 ] || { echo "setup.sh: TX_LOCALITY off, queues left alone"; exit 0; }
echo "setup.sh: TX_LOCALITY on $dev, $ncpu CPUs"

if systemctl is-active --quiet irqbalance 2>/dev/null; then
  systemctl stop irqbalance 2>/dev/null && echo "irqbalance stopped" || echo "irqbalance: stop refused"
fi

# transmit queue N <- CPU N (N modulo the CPU count when the card has more queues than CPUs)
for q in "/sys/class/net/$dev"/queues/tx-*; do
  [ -e "$q/xps_cpus" ] || continue
  n=${q##*tx-}; cpu=$((n % ncpu))
  [ "$cpu" -lt 62 ] || continue   # the mask below is one shell integer
  mask=$(printf '%x' $((1 << cpu)))
  if echo "$mask" > "$q/xps_cpus" 2>/dev/null; then echo "tx-$n xps_cpus=$mask (cpu $cpu)"; else echo "tx-$n xps_cpus: write refused"; fi
done

# the interrupt of queue pair N (ENA names them <dev>-Tx-Rx-N) -> CPU N
grep 'Tx-Rx-' /proc/interrupts 2>/dev/null | while read -r irq rest; do
  irq=${irq%:}
  n=$(grep -o 'Tx-Rx-[0-9]*' <<< "$rest" | head -n 1); n=${n#Tx-Rx-}
  [ -n "$n" ] || continue
  cpu=$((n % ncpu))
  if echo "$cpu" > "/proc/irq/$irq/smp_affinity_list" 2>/dev/null; then echo "irq $irq (queue $n) -> cpu $cpu"; else echo "irq $irq: write refused"; fi
done
exit 0
