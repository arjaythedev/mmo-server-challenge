#!/usr/bin/env bash
# Extra UDP burst headroom for Starfall's one-tick fan-out. Applies on top of
# the shared ops/tune-linux.sh settings; package installation belongs in install.sh.
set -euo pipefail
cat > /etc/sysctl.d/92-starfall-arena.conf <<'SYSCTL'
net.core.rmem_max = 67108864
net.core.wmem_max = 67108864
net.core.netdev_budget = 600
net.core.netdev_budget_usecs = 8000
SYSCTL
sysctl --system >/dev/null
