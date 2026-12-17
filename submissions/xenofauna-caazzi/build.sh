#!/usr/bin/env bash
# Build the Xenofauna server. Runs as a normal user inside this folder.
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
cd "$HERE"

mkdir -p bin

MOD="-mod=mod"
if [ -d vendor ]; then
  MOD="-mod=vendor"
fi

CGO_ENABLED=0 go build "$MOD" -trimpath -ldflags "-s -w" -o bin/xenofauna ./cmd/xenofauna
