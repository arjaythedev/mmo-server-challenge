#!/bin/sh
# Rebuild the pinned renderer and its original WGSL shaders without upstream demo assets.
set -eu
here=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
git -C "$tmp" init -q
git -C "$tmp" fetch -q --depth 1 https://github.com/JamesRandall/webgpu-doom-pathtracer.git 85afcdccfcb2779433e12df4b807d776fd7a4eb0
git -C "$tmp" checkout -q FETCH_HEAD
python3 "$here/adapt.py" "$tmp"
cp "$here/riverboat.ts" "$tmp/src/"
npx --yes esbuild@0.25.12 "$tmp/src/riverboat.ts" --bundle --format=esm --loader:.wgsl=text --minify --outfile="$here/../../web/doom/pathtracer.js"
