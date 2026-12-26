#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
export SML_CLOCK="${SML_CLOCK:-50}"
exec "${CARGO_TARGET_DIR:-./target}/release/snow-mans-land-server" --port "${PORT:-7000}" --seed "${HOTSPOT_SEED:-0}"
