#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
# The scoring box builds and runs on the same instance type
# (c6in.2xlarge): tune for its Ice Lake CPU.
PLAIN_RUSTFLAGS="${RUSTFLAGS:-} -C target-cpu=native"
RUSTFLAGS="$PLAIN_RUSTFLAGS" cargo build --release --locked -p tide-server

# Optional PGO: if pgo/tide-server.profdata exists, copy it to a
# checksum-named path so Cargo invalidates when the profile changes, then
# rebuild into target/pgo. Any failure keeps the plain release binary.
PROF="$PWD/pgo/tide-server.profdata"
if [ -f "$PROF" ]; then
  PGO_DIR="$PWD/target/pgo"
  CKSUM_PROF="$PGO_DIR/tide-server-$(cksum < "$PROF" | awk '{print $1}').profdata"
  if mkdir -p "$PGO_DIR" && cp "$PROF" "$CKSUM_PROF"; then
    echo "build.sh: PGO profile $PROF -> $CKSUM_PROF"
    if RUSTFLAGS="$PLAIN_RUSTFLAGS -C profile-use=$CKSUM_PROF -C llvm-args=-pgo-warn-missing-function" \
        cargo build --release --locked -p tide-server --target-dir "$PGO_DIR"; then
      cp "$PGO_DIR/release/tide-server" "$PWD/target/release/tide-server"
      echo "build.sh: PGO build installed"
    else
      echo "build.sh: warning: PGO build failed; keeping plain release binary" >&2
    fi
  else
    echo "build.sh: warning: could not prepare PGO profile; keeping plain release binary" >&2
  fi
fi
