#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
export PORT="${PORT:-7000}" TERRAIN="$PWD/terrain.txt"
exec ./target/release/ventborn-server
