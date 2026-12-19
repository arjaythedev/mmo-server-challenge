#!/usr/bin/env bash
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
cd "$HERE"
exec "$HERE/bin/p3-mmo" --port "${PORT:-7000}" --ports 16
