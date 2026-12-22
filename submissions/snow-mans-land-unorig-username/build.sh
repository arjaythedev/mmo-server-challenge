#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
flags=""; [ "$(uname -m)" = x86_64 ] && flags="-C target-cpu=native"
T="${CARGO_TARGET_DIR:-target}"
# Control first: a working plain binary exists before any PGO step. drive.sh fails the whole build on a
# nonzero exit, so the PGO steps share one deadline (t below) that leaves margin under the 600 s limit.
RUSTFLAGS="$flags" cargo build --release --locked -p snow-mans-land-server
echo "PGO: plain build done at ${SECONDS}s"
# Opt-in until a plain-vs-PGO sendbench A/B on x86 c6in shows view+pack at least 5% faster (aarch64: about 1.4%).
[ "${SML_PGO:-0}" = 1 ] || { echo "PGO: off (set SML_PGO=1 to enable)"; exit 0; }
t() { local s=$((500 - SECONDS)); [ $s -gt 0 ] || { echo "PGO: out of time" >&2; return 1; }; timeout $s "$@"; }
P="$(cd "$T" && pwd)/pgo"
# A bare subshell between set +e and set -e: set -e is ignored inside a subshell run from if, && or ||.
set +e
(
  set -e
  rm -rf "$P"; mkdir -p "$P/raw"
  host=$(rustc -vV | sed -n 's/^host: //p')
  prof="$(rustc --print sysroot)/lib/rustlib/$host/bin/llvm-profdata"
  [ -x "$prof" ] || { echo "PGO: no llvm-profdata at $prof" >&2; exit 1; }
  v=$("$prof" --version)   # captured, not piped: grep -q under pipefail can SIGPIPE the writer
  [[ "$v" == *"$(rustc -vV | sed -n 's/^LLVM version: //p')"* ]] || { echo "PGO: llvm-profdata LLVM version differs from rustc's" >&2; exit 1; }
  # Training: sendbench drives the real tick::apply, grid build and tick::send on a 23k peak crowd.
  # An example, not a test: it builds the lib with the release profile (panic=abort) like the server.
  CARGO_TARGET_DIR="$P/gen" RUSTFLAGS="$flags -Cprofile-generate=$P/raw" t cargo build --release --locked -p snow-mans-land-server --example sendbench
  echo "PGO: instrumented build done at ${SECONDS}s"
  rm -f "$P"/raw/*   # build scripts and proc macros were instrumented too; keep only the training run
  LLVM_PROFILE_FILE="$P/raw/%m_%p.profraw" t "$P/gen/release/examples/sendbench" --players 23000 --shape peak --ticks 60 --warmup 5 --runs 1
  echo "PGO: training done at ${SECONDS}s"
  # --sparse drops never-run functions (ingest, recv, sim), so they compile as without PGO instead of as cold.
  t "$prof" merge --sparse -o "$P/merged.profdata" "$P"/raw/*.profraw
  [ -s "$P/merged.profdata" ]
  CARGO_TARGET_DIR="$P/use" RUSTFLAGS="$flags -Cprofile-use=$P/merged.profdata" t cargo build --release --locked -p snow-mans-land-server
  echo "PGO: profile-use build done at ${SECONDS}s"
  cp "$P/use/release/snow-mans-land-server" "$T/release/.pgo.tmp"
  mv -f "$T/release/.pgo.tmp" "$T/release/snow-mans-land-server"   # atomic swap; run.sh's path is unchanged
)
rc=$?
set -e
if [ $rc = 0 ]; then echo "PGO: used"; else echo "PGO: failed ($rc), keeping the plain build" >&2; fi
