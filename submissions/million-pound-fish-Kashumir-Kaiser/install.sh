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
  apt-get install -y -qq curl ca-certificates build-essential pkg-config python3
  export RUSTUP_HOME=/usr/local/rustup
  export CARGO_HOME=/usr/local/cargo
  curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y --no-modify-path --profile minimal --default-toolchain 1.100.1
  chmod -R a+rX /usr/local/rustup /usr/local/cargo
  # Wrappers, not symlinks: the rustup proxies need RUSTUP_HOME to find the
  # toolchain. CARGO_HOME stays the user's own ~/.cargo (crate downloads).
  for t in cargo rustc rustup; do
    printf '#!/bin/sh\nexport RUSTUP_HOME=/usr/local/rustup\nexec /usr/local/cargo/bin/%s "$@"\n' "$t" > "/usr/local/bin/$t"
    chmod 755 "/usr/local/bin/$t"
  done
fi

# Match llvm-profdata to rustc. Install outside the ten-minute build budget.
# A missing optional profiler leaves the normal native control available.
if ! command -v python3 >/dev/null 2>&1; then
  apt-get update -qq
  apt-get install -y -qq python3
fi
if command -v rustup >/dev/null 2>&1 && command -v rustc >/dev/null 2>&1; then
  host=$(rustc -vV | sed -n 's/^host: //p')
  sysroot=$(rustc --print sysroot)
  if [ ! -x "$sysroot/lib/rustlib/$host/bin/llvm-profdata" ]; then
    if ! rustup component add llvm-tools-preview; then
      echo "PGO tools unavailable; automatic build will retain native control" >&2
    fi
  fi
  if [ -d /usr/local/rustup ]; then
    chmod -R a+rX /usr/local/rustup
  fi
fi
