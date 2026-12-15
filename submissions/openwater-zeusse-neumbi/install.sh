#!/usr/bin/env bash
# Submission contract: runs once as root on a clean Ubuntu 24.04 box to
# install the Rust toolchain and build dependencies.
#
# build.sh and run.sh run later as a normal user in a fresh shell: put
# the toolchain on a path every user already has (/usr/local/bin) and
# don't rely on ~/.bashrc or variables exported here.
set -euo pipefail
if ! command -v cargo >/dev/null 2>&1; then
  export DEBIAN_FRONTEND=noninteractive
  apt-get update -qq
  apt-get install -y -qq --no-install-recommends build-essential pkg-config curl ca-certificates
  export RUSTUP_HOME=/usr/local/rustup
  export CARGO_HOME=/usr/local/cargo
  curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y --no-modify-path --profile minimal --default-toolchain stable
  chmod -R a+rX /usr/local/rustup /usr/local/cargo
  # Wrappers, not symlinks: the rustup proxies need RUSTUP_HOME to find
  # the toolchain. CARGO_HOME stays the user's own ~/.cargo (crate
  # downloads), so an unprivileged builder needs no write access here.
  for t in cargo rustc rustup; do
    printf '#!/bin/sh\nexport RUSTUP_HOME=/usr/local/rustup\nexec /usr/local/cargo/bin/%s "$@"\n' "$t" > "/usr/local/bin/$t"
    chmod 755 "/usr/local/bin/$t"
  done
fi
