#!/usr/bin/env bash
# Submission contract: runs once as root on a clean Ubuntu 24.04 box to install
# your language toolchain and build dependencies.
#
# build.sh and run.sh run later as a normal user, in a fresh shell: put the
# toolchain on a path every user already has (/usr/local/bin), and don't rely
# on ~/.bashrc, /etc/profile.d or variables exported here.
set -euo pipefail
if ! command -v cargo >/dev/null 2>&1; then
  apt-get update -qq
  apt-get install -y -qq curl ca-certificates xz-utils build-essential pkg-config
  export RUSTUP_HOME=/usr/local/rustup
  export CARGO_HOME=/usr/local/cargo
  # Pinned: pgo/mmo-server.profdata only loads into the LLVM of the rustc that recorded it.
  curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y --no-modify-path --profile minimal --default-toolchain 1.100.1
  chmod -R a+rX /usr/local/rustup /usr/local/cargo
  # Wrappers, not symlinks: the rustup proxies need RUSTUP_HOME to find the
  # toolchain. CARGO_HOME stays the user's own ~/.cargo (crate downloads).
  for t in cargo rustc rustup; do
    printf '#!/bin/sh\nexport RUSTUP_HOME=/usr/local/rustup\nexec /usr/local/cargo/bin/%s "$@"\n' "$t" > "/usr/local/bin/$t"
    chmod 755 "/usr/local/bin/$t"
  done
fi

case "$(uname -m)" in
  x86_64) arch=x64; sha=d97f6cf3dcda8aac8401ffc168b0e6b6debb387a10816752e40e4bc88de33fa2 ;;
  aarch64) arch=arm64; sha=2c80687029b236cb3db838be270e061391b6cee0bf32ac9aa303a3f15c405152 ;;
  *) echo "Unsupported Node.js architecture: $(uname -m)" >&2; exit 1 ;;
esac
node_dir=/opt/four-winds-node-22.24.0
if [ ! -x "$node_dir/bin/node" ]; then
  archive=$(mktemp)
  trap 'rm -f "$archive"' EXIT
  curl -fsSL --retry 3 "https://nodejs.org/dist/v22.24.0/node-v22.24.0-linux-$arch.tar.xz" -o "$archive"
  echo "$sha  $archive" | sha256sum -c -
  mkdir -p "$node_dir"
  tar -xJf "$archive" --strip-components=1 --no-same-owner -C "$node_dir"
fi
