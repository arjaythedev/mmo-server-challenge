#!/bin/sh
# Standalone native arithmetic audit; no Rust or Lean toolchain needed.
set -eu
cd "$(dirname "$0")/.."
case "$#" in
    0) ;;
    1) test "$1" = --exhaustive ;;
    *) echo "usage: $0 [--exhaustive]" >&2; exit 2 ;;
esac
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT HUP INT TERM
"${CC:-cc}" -O3 -std=c11 -Wall -Wextra -Werror -fno-fast-math -ffp-contract=off \
    verified/check_native.c -lm -o "$tmp/check"
"$tmp/check" "$@"
