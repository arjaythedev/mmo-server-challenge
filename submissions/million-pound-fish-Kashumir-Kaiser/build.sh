#!/bin/sh
set -eu
cd "$(dirname "$0")"
# CI and the official host compile and run on the same CPU.
# No fast-math, PGO training, prebuilt binary, or external build dependency.
export RUSTFLAGS="${RUSTFLAGS:+$RUSTFLAGS }-C target-cpu=native"
cargo build --release --locked -p tide-server --features compact-accounts,udp-mailbox-isolated,udp-queue-soa,udp-lazy-reorder,udp-native-address,udp-class-bitmap,udp-compact-out
cp terrain.txt web/terrain.txt
