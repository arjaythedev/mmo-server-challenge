#!/usr/bin/env bash
# Runs as a normal user from inside this folder. Starfall has no dependencies
# and no build step for the server or the browser client; just check syntax.
set -euo pipefail
cd "$(dirname "$0")"
node --check server.js
test -f web/index.html
echo "build ok"
