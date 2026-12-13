#!/usr/bin/env bash
# Submission contract: runs once as root on a clean Ubuntu 24.04 box to install
# Rust toolchain and build dependencies into /usr/local/bin.
set -euo pipefail
if ! command -v cargo >/dev/null 2>&1; then
  apt-get update -qq
  apt-get install -y -qq --no-install-recommends curl ca-certificates build-essential pkg-config \
    || (apt-get update -qq && apt-get install -y -qq --no-install-recommends --fix-missing curl ca-certificates build-essential pkg-config)
  export RUSTUP_HOME=/usr/local/rustup
  export CARGO_HOME=/usr/local/cargo
  curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y --no-modify-path --profile minimal --default-toolchain stable
  chmod -R a+rX /usr/local/rustup /usr/local/cargo
  for t in cargo rustc rustup; do
    printf '#!/bin/sh\nexport RUSTUP_HOME=/usr/local/rustup\nexec /usr/local/cargo/bin/%s "$@"\n' "$t" > "/usr/local/bin/$t"
    chmod 755 "/usr/local/bin/$t"
  done
fi
