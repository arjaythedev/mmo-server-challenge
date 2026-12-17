#!/usr/bin/env bash
# Paired 8k tick benchmark for two trees on the same host.
#
# Precompiles both game test binaries once, then alternates base/candidate
# order so host drift affects both sides equally. Compare the paired ratios and
# medians, not one run against a stored number.
#
#   ./scripts/bench-ab.sh /tmp/opencode/xf-base/submissions/xenofauna-caazzi \
#                         /tmp/opencode/xf-a1/submissions/xenofauna-caazzi
#   ./scripts/bench-ab.sh <base-dir> <candidate-dir> --pairs 5 --benchtime 3s
#
# Environment: GOMAXPROCS (default 2), BENCH_REGEX (default ^BenchmarkTick/8k$),
# BENCH_PKG (default ./internal/game).
set -euo pipefail

usage() {
  cat <<'EOF'
usage: ./scripts/bench-ab.sh <base-dir> <candidate-dir> [--pairs N] [--benchtime D]

  base-dir, candidate-dir  submission directories, or any Go module roots that
                           contain the BENCH_PKG package (default ./internal/game)
  --pairs N                alternating base/candidate pairs (default 3)
  --benchtime D            go test -benchtime value (default 2s)

Environment: GOMAXPROCS (default 2), BENCH_REGEX (default ^BenchmarkTick/8k$),
BENCH_PKG (default ./internal/game).
EOF
}

BASE=""
CAND=""
PAIRS=3
BENCHTIME="2s"
BENCH_REGEX="${BENCH_REGEX:-^BenchmarkTick/8k$}"
BENCH_PKG="${BENCH_PKG:-./internal/game}"
GOMAXPROCS="${GOMAXPROCS:-2}"

while [ "$#" -gt 0 ]; do
  case "$1" in
    --pairs)     PAIRS="${2:?--pairs needs a value}"; shift 2 ;;
    --benchtime) BENCHTIME="${2:?--benchtime needs a value}"; shift 2 ;;
    -h|--help)   usage; exit 0 ;;
    -*)          echo "unknown argument: $1" >&2; usage >&2; exit 2 ;;
    *)
      if [ -z "$BASE" ]; then
        BASE="$1"
      elif [ -z "$CAND" ]; then
        CAND="$1"
      else
        echo "too many directories: $1" >&2; usage >&2; exit 2
      fi
      shift
      ;;
  esac
done

if [ -z "$BASE" ] || [ -z "$CAND" ]; then
  usage >&2
  exit 2
fi
if ! [[ "$PAIRS" =~ ^[1-9][0-9]*$ ]]; then
  echo "--pairs must be a positive integer, got $PAIRS" >&2
  exit 2
fi

abs_dir() {
  if [ ! -d "$1" ]; then
    echo "directory not found: $1" >&2
    exit 2
  fi
  (cd "$1" && pwd)
}

BASE="$(abs_dir "$BASE")"
CAND="$(abs_dir "$CAND")"
PKG_DIR="${BENCH_PKG#./}"
for dir in "$BASE" "$CAND"; do
  if [ ! -f "$dir/go.mod" ] || [ ! -d "$dir/$PKG_DIR" ]; then
    echo "$dir is not a Go module with $PKG_DIR" >&2
    exit 2
  fi
done

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

echo "compiling ${BENCH_PKG##*/} test binaries"
(cd "$BASE" && go test -c -o "$tmp/base.test" "$BENCH_PKG")
(cd "$CAND" && go test -c -o "$tmp/cand.test" "$BENCH_PKG")

extract_metrics() {
  awk '
    /^Benchmark/ && /ns\/op/ {
      ns = ""; bytes = "0"; allocs = "0"
      for (i = 1; i <= NF; i++) {
        if ($i == "ns/op") ns = $(i-1)
        else if ($i == "B/op") bytes = $(i-1)
        else if ($i == "allocs/op") allocs = $(i-1)
      }
      if (ns != "") {
        print ns, bytes, allocs
        exit
      }
    }
  ' "$1"
}

run_side() {  # side label binary logfile
  local side="$1" binary="$2" logfile="$3"
  if ! GOMAXPROCS="$GOMAXPROCS" "$binary" \
    -test.run '^$' -test.bench "$BENCH_REGEX" \
    -test.benchtime "$BENCHTIME" -test.benchmem >"$logfile" 2>&1; then
    cat "$logfile" >&2
    echo "$side benchmark failed" >&2
    exit 1
  fi
  if ! grep -q '^Benchmark' "$logfile"; then
    cat "$logfile" >&2
    echo "$side benchmark produced no result for BENCH_REGEX=$BENCH_REGEX" >&2
    exit 1
  fi
}

results="$tmp/results.tsv"
: >"$results"
ratios="$tmp/ratios.txt"
: >"$ratios"

printf 'running %d pairs: benchtime=%s GOMAXPROCS=%s regex=%s\n' \
  "$PAIRS" "$BENCHTIME" "$GOMAXPROCS" "$BENCH_REGEX"
for pair in $(seq 1 "$PAIRS"); do
  if [ $((pair % 2)) -eq 1 ]; then
    order=(base cand)
    order_text="base/cand"
  else
    order=(cand base)
    order_text="cand/base"
  fi
  for side in "${order[@]}"; do
    if [ "$side" = "base" ]; then
      run_side "$side" "$tmp/base.test" "$tmp/base-$pair.log"
      if ! read -r ns bytes allocs < <(extract_metrics "$tmp/base-$pair.log"); then
        echo "could not parse $side benchmark output for pair $pair" >&2
        exit 1
      fi
    else
      run_side "$side" "$tmp/cand.test" "$tmp/cand-$pair.log"
      if ! read -r ns bytes allocs < <(extract_metrics "$tmp/cand-$pair.log"); then
        echo "could not parse $side benchmark output for pair $pair" >&2
        exit 1
      fi
    fi
    printf '%s\t%s\t%s\t%s\t%s\n' "$pair" "$side" "$ns" "$bytes" "$allocs" >>"$results"
  done

  base_ns="$(awk -F'\t' -v p="$pair" '$1==p && $2=="base" {print $3}' "$results")"
  cand_ns="$(awk -F'\t' -v p="$pair" '$1==p && $2=="cand" {print $3}' "$results")"
  ratio="$(awk -v b="$base_ns" -v c="$cand_ns" 'BEGIN { printf "%.4f", c / b }')"
  printf '%s\n' "$ratio" >>"$ratios"
  awk -v p="$pair" -v order="$order_text" -v b="$base_ns" -v c="$cand_ns" -v r="$ratio" \
    'BEGIN { printf "pair %d (%s): base %.2f ms  cand %.2f ms  ratio %s\n", p, order, b / 1e6, c / 1e6, r }'
done

median() {  # side column
  awk -F'\t' -v side="$1" -v col="$2" '$2 == side { print $col }' "$results" \
    | sort -n \
    | awk '{ a[NR] = $1 } END {
        if (NR == 0) { print "0"; exit }
        if (NR % 2 == 1) printf "%.6f\n", a[(NR + 1) / 2]
        else printf "%.6f\n", (a[NR / 2] + a[NR / 2 + 1]) / 2
      }'
}

base_ns="$(median base 3)"
cand_ns="$(median cand 3)"
base_bytes="$(median base 4)"
cand_bytes="$(median cand 4)"
base_allocs="$(median base 5)"
cand_allocs="$(median cand 5)"
ratio_med="$(sort -n "$ratios" | awk '{ a[NR] = $1 } END {
  if (NR % 2 == 1) printf "%.4f\n", a[(NR + 1) / 2]
  else printf "%.4f\n", (a[NR / 2] + a[NR / 2 + 1]) / 2
}')"

printf '\nsummary (%d paired runs, benchtime=%s, GOMAXPROCS=%s)\n' \
  "$PAIRS" "$BENCHTIME" "$GOMAXPROCS"
awk -v b="$base_ns" -v c="$cand_ns" -v bb="$base_bytes" -v cb="$cand_bytes" \
  -v ba="$base_allocs" -v ca="$cand_allocs" -v r="$ratio_med" \
  'BEGIN {
    printf "median base: %.2f ms/tick, %.1f B/op, %.1f allocs/op\n", b / 1e6, bb, ba
    printf "median cand: %.2f ms/tick, %.1f B/op, %.1f allocs/op\n", c / 1e6, cb, ca
    printf "median paired ratio cand/base: %s (%.1f%% change)\n", r, (r - 1) * 100
  }'
