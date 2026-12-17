#!/usr/bin/env bash
# Run the Xenofauna server in the foreground.
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
cd "$HERE"

exec ./bin/xenofauna --port "${PORT:-7000}" --seed "${HOTSPOT_SEED:-42}"
