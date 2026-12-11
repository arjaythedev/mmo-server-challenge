#!/usr/bin/env bash
set -euo pipefail
sysctl -w net.core.rmem_max=67108864
