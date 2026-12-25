#!/usr/bin/env bash
# Called by build.sh: the NIFs instrumented, one scripted crowd (pgo/train.exs), the NIFs again with the profile.
# Exits non-zero at the first thing that goes wrong (build.sh then keeps the plain optimized NIFs). Opens no fixed
# port and needs no network; ~10 s of work, the training under a hard timeout.
set -euo pipefail
cd "$(dirname "$0")/.."
export MIX_ENV=prod
PRIV=_build/prod/lib/nether_farm/priv
export NF_PGO_DIR="${NF_PGO_DIR:?}"
rm -rf "$NF_PGO_DIR"
unset NF_PGO
mix compile >/dev/null 2>&1                     # the Elixir code and the plain NIFs: the fallback is ready
NF_PGO=gen mix compile >/dev/null 2>&1
nm -D "$PRIV/view_nif.so" | grep -q __gcov_     # instrumented, or no profile would ever be written
# one UDP socket per scripted client: ask for more descriptors when the shell allows it
ulimit -n "$(ulimit -Hn)" 2>/dev/null || true
fds=$(ulimit -n)
clients=$(( fds > 1100 ? 800 : (fds > 400 ? fds - 300 : 100) ))
NF_PGO=gen PGO_CLIENTS=$clients PGO_TICKS="${PGO_TICKS:-300}" PGO_SEED="${PGO_SEED:-4242}" timeout -k 10 100 mix run --no-start pgo/train.exs </dev/null >"$NF_PGO_DIR.log" 2>&1
for n in view_nif send_nif; do find "$NF_PGO_DIR" -name "*$n.so-$n.gcda" -size +0 | grep -q .; done
NF_PGO=use mix compile >/dev/null 2>&1
