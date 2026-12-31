#!/bin/sh
# Rebuild the checked-in browser engine with Emscripten (Ubuntu 24.04).
set -eu
here=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
out="$here/../../web/doom"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
tar xzf "$here/doomgeneric-src.tar.gz" -C "$tmp"
cd "$tmp/upstream/doomgeneric"
# Capture the original sprite pass after Doom has resolved wall occlusion.
python3 "$here/adapt.py"

sources=$(sed -n 's/^SRC_DOOM = //p' Makefile | sed 's/doomgeneric_xlib.o//;s/\.o/.c/g')
# shellcheck disable=SC2086
emcc -O2 -w -DNORMALUNIX -DLINUX -DDOOMGENERIC_RESX=640 -DDOOMGENERIC_RESY=400 -I. -I"$here" $sources "$here/casino.c" \
  --no-entry -sEMULATE_FUNCTION_POINTER_CASTS=1 -sMODULARIZE=1 -sEXPORT_ES6=1 -sENVIRONMENT=web -sFILESYSTEM=1 -sFORCE_FILESYSTEM=1 \
  -sEXPORTED_RUNTIME_METHODS="['FS']" -sALLOW_MEMORY_GROWTH=1 -sINITIAL_MEMORY=33554432 -sEXIT_RUNTIME=0 \
  -o "$out/engine.js"
sed -i 's/[[:space:]]\+$//' "$out/engine.js"
chmod 644 "$out/engine.wasm"
