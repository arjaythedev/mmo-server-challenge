#!/bin/sh
set -eu
apt-get update
apt-get install -y --no-install-recommends ca-certificates gcc libc6-dev git make libssl-dev
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
git init -q "$work"
git -C "$work" fetch -q --depth 1 https://github.com/edubart/nelua-lang.git a58450563e2d2ec49bff499865c8b5cfdf6ff81a
git -C "$work" checkout -q FETCH_HEAD
make -C "$work" -j"$(nproc)"
make -C "$work" install
