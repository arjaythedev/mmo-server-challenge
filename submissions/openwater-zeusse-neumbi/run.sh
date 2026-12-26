#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
exec ./target/release/tide-server --port "${PORT:-7000}" --ports 16 --transport udp --tx-mode inline --terrain "$PWD/terrain.txt"
