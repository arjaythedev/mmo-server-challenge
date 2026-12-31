#!/bin/sh
set -eu
cd "$(dirname "$0")"
mkdir -p build
# install.sh supplies GCC. Use the benchmarked compiler by default and
# honor CC for other toolchains. A host with only cc can still build.
cc=${CC:-gcc}
if [ -z "${CC:-}" ] && ! command -v gcc >/dev/null 2>&1; then
  cc=cc
fi
"$cc" -O3 -pthread -Wall -Wextra -Werror -c linux.c -o build/linux.o
"${NELUA:-nelua}" --no-cache --binary --release --cc="$cc" \
  --cflags="-O3 -I. -fwrapv -fno-strict-aliasing -ffp-contract=off" \
  --ldflags="build/linux.o -pthread -lcrypto -lm" -o build/hellcasino server.nelua
