#!/bin/sh
# Emscripten 3.1.6 (Ubuntu 24.04). All compiled engine code is upstream JFBuild.
set -eu
here=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
web="$here/../../web/build-engine"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
ref=6400c341be24e227dfffd0fa6b32ddcf3c6f22ff
if [ -n "${JFBUILD_SOURCE:-}" ]; then
    src=$JFBUILD_SOURCE
else
    git init -q "$tmp/jfbuild"
    git -C "$tmp/jfbuild" fetch -q --depth=1 https://github.com/jonof/jfbuild.git "$ref"
    git -C "$tmp/jfbuild" checkout -q FETCH_HEAD
    src=$tmp/jfbuild
fi
cd "$src"
test "$(git rev-parse HEAD)" = "$ref"
mkdir -p "$web"
emcc -O2 -flto -DNDEBUG -DB_LITTLE_ENDIAN=1 -DB_BIG_ENDIAN=0 -DB_ENDIAN_C_INLINE=1 -fcommon -DUSE_ASM=0 -DUSE_OPENGL=0 -DUSE_POLYMOST=0 \
  -Iinclude -Isrc src/engine.c src/a-c.c src/pragmas.c src/crc32.c src/cache1d.c \
  src/kplib.c src/compat.c "$here/packet.c" --no-entry -sMODULARIZE=1 -sEXPORT_ES6=1 \
  -sENVIRONMENT=web -sFILESYSTEM=1 -sFORCE_FILESYSTEM=1 -sEXPORTED_RUNTIME_METHODS='["FS"]' \
  -sINITIAL_MEMORY=33554432 -sALLOW_MEMORY_GROWTH=1 -o "$web/engine.js"
sed -i 's/[[:space:]]\+$//' "$web/engine.js"
chmod 644 "$web/engine.wasm"
tr -d '\r' < buildlic.txt > "$web/BUILDLIC.TXT"
