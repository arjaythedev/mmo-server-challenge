#!/usr/bin/env bash
# Builds the server from source (non-root). Standard library only: no
# third-party modules to download.
set -euo pipefail
cd "$(dirname "$0")"
GO=go
if [ -x /usr/local/go/bin/go ]; then GO=/usr/local/go/bin/go; fi
export GOTOOLCHAIN=local CGO_ENABLED=0
mkdir -p bin
"$GO" build -trimpath -o bin/starfall-server ./server
# the browser client draws the same terrain map the server and bots use
cp terrain.txt web/terrain.txt
echo "built bin/starfall-server with $("$GO" version)"
