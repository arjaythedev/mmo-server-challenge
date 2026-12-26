#!/usr/bin/env bash
# Submission contract: runs as a normal user from inside this folder.
# Receives HOTSPOT_SEED (and optional PORT, default 7000). Listens on UDP PORT..PORT+15,
# in the foreground until killed.
set -euo pipefail
cd "$(dirname "$0")"
export PORT="${PORT:-7000}"
export HOTSPOT_SEED="${HOTSPOT_SEED:-1}"
# The terrain map: the switch is the file terrain.txt in this folder (the one the referee and dev/local.sh
# hand to the bots, so server and bots can't disagree). maps/ has maps to copy there; NF_TERRAIN=path
# names another file for a test. No file: the open map.
if [ -z "${NF_TERRAIN:-}" ] && [ -f terrain.txt ]; then export NF_TERRAIN="$PWD/terrain.txt"; fi
# Defaults measured together on the official pair (2026-12-12: the ramp went from 20,000 to 23,000 with
# these and two more switches on); each can be overridden from the environment:
#   NF_DF=1     the sockets set DF, so the kernel skips its fragmentation path (NF_DF=0 turns it off)
#   NF_VLEN=64  messages per sendmmsg call (1..1024)
#   NF_SBT=db   schedulers bound to CPUs, through +stbt, which still boots where binding is not
#               supported (NF_SBT=u leaves them unbound)
#   NF_RXDRAIN=1  each shard reads its own socket (recvmmsg once at the start of phase 1 and once at
#               the end of phase 2) and the BEAM never polls it. Measured on the official pair at 22,000
#               players (2026-12-12, same run, same bots): 11% less CPU per datagram, because a polled
#               socket makes every transmitted datagram pay a wake-up, and gen_udp costs a message per
#               received one (NF_RXDRAIN=0 gives gen_udp's active mode back)
#   NF_RXC=1    (only with NF_RXDRAIN=1) the common datagrams of a joined client, an ack or the one MOVE
#               the server expects next, are handled in C inside the drain (c_src/rx_core.c) and never
#               reach Elixir: 96% of what arrives; any other datagram takes the usual path. Measured on the
#               official pair at 22,000 players (2026-12-15, same run, same bots): 3.5% less CPU per
#               datagram and 1.3-1.4 ms off the tick at the crowd peak (NF_RXC=0 turns it off)
export NF_DF="${NF_DF:-1}"
export NF_VLEN="${NF_VLEN:-64}"
export NF_RXDRAIN="${NF_RXDRAIN:-1}"
#   NF_SKIP_PHASE=1  (only with NF_SKIP=1) after a skipped tick, the 4 turns of the far players' updates
#               carry on where they were, instead of two turns landing on the same tick
#               (lib/nether_farm/coordinator.ex). Checked locally (2026-12-22): that tick's datagrams go
#               from 1.43x its neighbours' to 1.00x; not measured on the official pair (NF_SKIP_PHASE=0
#               turns it off)
#   NF_HSB=1    when the hotspot moves, its frame goes to every idle session's native queue in one call
#               instead of a map rebuild over all sessions in every shard (lib/nether_farm/shard.ex); same
#               frames at the same time. Measured locally at 22,000 (2026-12-21): the jump tick, the worst
#               of each minute, 22.5-23.5 -> 17-18 ms (NF_HSB=0 turns it off)
#   NF_WSCAN=1  the view fetches a player's previous visible set into the cache before it needs it
#               (c_src/view_nif.c). Same bytes sent; about 1% less view time locally (NF_WSCAN=0 turns it off)
#   NF_SKIP=1   a tick that would start over 50 ms late (NF_SKIP_MS) is skipped instead of run late
#               (lib/nether_farm/coordinator.ex). It trades lag for missed ticks, only when overloaded.
#               Measured on the official pair at 25,000 players (2026-12-22, same run, same bots): tick p99
#               270-296 -> 55 ms, for 0.58% missed ticks instead of 0 (NF_SKIP=0 turns it off)
# On in the code itself, each off with =0 (same records sent either way; for A/B tests): NF_FUSE and NF_PF (c_src/view_nif.c),
# NF_CELLKEY (c_src/view_nif.c), NF_LOCKB (c_src/sess_core.c), NF_RXPF (c_src/rx_core.c), NF_POOLTAB (lib/nether_farm/pool.ex).
# The same way: NF_IOV1 (c_src/batch_core.h: neighbouring datagrams of a UDP GSO message go as one iovec; same bytes) and
# NF_PADSEG (c_src/sess_core.c: a datagram that would be a few bytes short of the GSO segment size is filled with zeros, as
# PROTOCOL.md allows, so a viewer's datagrams go in one kernel message).
export NF_RXC="${NF_RXC:-1}"
export NF_HSB="${NF_HSB:-1}"
export NF_WSCAN="${NF_WSCAN:-1}"
export NF_SKIP="${NF_SKIP:-1}"
export NF_SKIP_PHASE="${NF_SKIP_PHASE:-1}"
# +sbwt none: idle schedulers sleep instead of spinning (the bots share the box).
# Unset by default: NF_SBWT=very_short (or any value +sbwt takes) lets an idle scheduler spin that long
# before it sleeps; NF_SWT=very_low (or any value +swt takes) wakes sleeping schedulers sooner.
# A caller's own ERL_AFLAGS replaces all of it.
export ERL_AFLAGS="${ERL_AFLAGS:-+sbwt ${NF_SBWT:-none} +sbwtdcpu none +sbwtdio none +stbt ${NF_SBT:-db}${NF_SWT:+ +swt $NF_SWT}}"
echo "run.sh: NF_DF=$NF_DF NF_VLEN=$NF_VLEN NF_RXDRAIN=$NF_RXDRAIN NF_RXC=$NF_RXC NF_HSB=$NF_HSB NF_WSCAN=$NF_WSCAN NF_SKIP=$NF_SKIP NF_SKIP_PHASE=$NF_SKIP_PHASE ERL_AFLAGS=$ERL_AFLAGS" >&2
exec ./_build/prod/rel/nether_farm/bin/nether_farm start
