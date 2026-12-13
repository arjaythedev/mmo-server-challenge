#!/usr/bin/env bash
# Submission contract: runs once as root on a clean Ubuntu 24.04 box to install
# the .NET 11 SDK. build.sh and run.sh run later as a normal user in a fresh
# shell: put the toolchain on /usr/local/bin, not ~/.bashrc.
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive

apt-get update -qq
apt-get install -y -qq --no-install-recommends \
  ca-certificates curl libicu74

DOTNET_ROOT=/usr/share/dotnet
install -d "$DOTNET_ROOT"
curl -fsSL https://dot.net/v1/dotnet-install.sh -o /tmp/dotnet-install.sh
bash /tmp/dotnet-install.sh --channel 11.0 --install-dir "$DOTNET_ROOT"
chmod -R a+rX "$DOTNET_ROOT"

# Wrapper, not a bare symlink: the host may already have another `dotnet` on PATH.
printf '#!/bin/sh\nexport DOTNET_ROOT=/usr/share/dotnet\nexec /usr/share/dotnet/dotnet "$@"\n' \
  > /usr/local/bin/dotnet
chmod 755 /usr/local/bin/dotnet
