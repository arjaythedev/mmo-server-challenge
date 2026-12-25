#!/usr/bin/env bash
# The server requests 32 MiB per socket. Preserve higher host limits.
set -euo pipefail
for key in net.core.rmem_max net.core.wmem_max; do
  if (( $(sysctl -n "$key") < 33554432 )); then
    sysctl -q -w "$key=33554432"
  fi
done
