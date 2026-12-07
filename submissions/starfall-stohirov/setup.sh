#!/usr/bin/env bash
# Optional, as root, on top of ops/tune-linux.sh: room for bigger UDP socket
# buffers, so a tick's burst of sends never has to wait on the kernel.
set -euo pipefail
sysctl -w net.core.rmem_max=67108864 net.core.wmem_max=67108864 >/dev/null || echo "setup.sh: could not raise socket buffer limits (the server still runs)" >&2
