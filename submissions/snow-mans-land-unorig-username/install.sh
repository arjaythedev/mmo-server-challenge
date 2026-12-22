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
  apt-get install -y -qq curl ca-certificates build-essential pkg-config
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
# llvm-profdata for build.sh's PGO step, from the pinned toolchain's own LLVM. Runs even where cargo
# already exists; build.sh (non-root) cannot write /usr/local/rustup. A failure only means build.sh skips PGO.
export RUSTUP_HOME=/usr/local/rustup
rustup component add llvm-tools --toolchain 1.100.1 || echo "llvm-tools unavailable; build.sh will build without PGO" >&2
chmod -R a+rX /usr/local/rustup || true
