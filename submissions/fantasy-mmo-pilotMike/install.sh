#!/usr/bin/env bash
# Submission contract: runs once as root on a clean Ubuntu 24.04 box to install
# the .NET 11 SDK. build.sh and run.sh run later as a normal user in a fresh
# shell: put the toolchain on /usr/local/bin, not ~/.bashrc.
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive

apt-get update -qq

# Scoring box is Ubuntu 24.04 (libicu74). Laptop rehearsal may be newer
# (e.g. 26.04 → libicu78). Prefer the scoring package when present.
icu_pkg=libicu74
if ! apt-cache show "$icu_pkg" >/dev/null 2>&1; then
  icu_pkg=$(apt-cache search --names-only '^libicu[0-9]+$' | awk '{print $1}' | sort -V | tail -1)
  if [[ -z "$icu_pkg" ]]; then
    echo "install.sh: no libicuN package found" >&2
    exit 1
  fi
  echo "install.sh: libicu74 unavailable; using $icu_pkg"
fi

apt-get install -y -qq --no-install-recommends \
  ca-certificates curl "$icu_pkg"

DOTNET_ROOT=/usr/share/dotnet
install -d "$DOTNET_ROOT"
curl -fsSL https://dot.net/v1/dotnet-install.sh -o /tmp/dotnet-install.sh
bash /tmp/dotnet-install.sh --channel 11.0 --install-dir "$DOTNET_ROOT"
chmod -R a+rX "$DOTNET_ROOT"

# Wrapper, not a bare symlink: the host may already have another `dotnet` on PATH.
# If that path is a snap symlink, writing through it hits a read-only squashfs —
# remove the link first, then write a real file.
rm -f /usr/local/bin/dotnet
printf '#!/bin/sh\nexport DOTNET_ROOT=/usr/share/dotnet\nexec /usr/share/dotnet/dotnet "$@"\n' \
  > /usr/local/bin/dotnet
chmod 755 /usr/local/bin/dotnet
