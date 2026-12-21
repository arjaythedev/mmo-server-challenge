#!/usr/bin/env bash
# Optional system tuning only. Package installs belong in install.sh.
# Raise the kernel socket-buffer ceilings above the base 16 MiB limit so the
# server's 32 MiB socket requests are not clamped on the benchmark box.
set -euo pipefail
sysctl -w net.core.rmem_max=67108864 >/dev/null
sysctl -w net.core.wmem_max=67108864 >/dev/null
