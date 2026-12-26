#!/bin/sh
set -eu
cd "$(dirname "$0")"
# Use the same ordinary server code for every player. PGO training happens
# only on an isolated loopback instance before the release is published.
# TIDE_BUILD_PGO=off builds the matched uninstrumented compiler control.
exec python3 tools/auto_pgo.py
