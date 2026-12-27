#!/usr/bin/env bash
# Compare two archived benchmark runs.
#
#   ./scripts/bench-diff.sh bench-results/20260101T000000Z_abc1234 \
#                         bench-results/20260102T000000Z_def5678
#   ./scripts/bench-diff.sh run-a run-b --fail-on-regression
#
# Reads bot.txt from both runs. metrics-after.txt is optional: every metrics
# row prints n/a when it is missing, and the script never fails because of it.
# With --fail-on-regression, exit 1 when B's tick jitter p95 or p99 is more
# than 20% worse than A's.
set -euo pipefail

usage() {
  cat <<'EOF'
usage: ./scripts/bench-diff.sh <run-a-dir> <run-b-dir> [--fail-on-regression]

  run-a-dir, run-b-dir  directories written by scripts/bench.sh
  --fail-on-regression  exit 1 if B's tick p95/p99 is >20% worse than A's
EOF
}

A=""
B=""
FAIL_REGRESSION=0

for arg in "$@"; do
  case "$arg" in
    --fail-on-regression) FAIL_REGRESSION=1 ;;
    -h|--help) usage; exit 0 ;;
    -*) echo "unknown argument: $arg" >&2; usage >&2; exit 2 ;;
    *)
      if [ -z "$A" ]; then
        A="$arg"
      elif [ -z "$B" ]; then
        B="$arg"
      else
        echo "too many run directories: $arg" >&2
        usage >&2
        exit 2
      fi
      ;;
  esac
done

if [ -z "$A" ] || [ -z "$B" ]; then
  usage >&2
  exit 2
fi

for dir in "$A" "$B"; do
  if [ ! -d "$dir" ]; then
    echo "run directory not found: $dir" >&2
    exit 2
  fi
  if [ ! -r "$dir/bot.txt" ]; then
    echo "missing bot.txt in $dir" >&2
    exit 2
  fi
done

# bot_value <file> <extended-regex with one capture> -> last matching value, or n/a
bot_value() {
  local v
  v="$(sed -nE "$2" "$1" | tail -n 1 || true)"
  if [ -n "$v" ]; then printf '%s' "$v"; else printf 'n/a'; fi
}

bot_parts() {
  local f="$1"
  local line p50 p95 p99
  line="$(sed -nE 's/.*tick jitter p50 ([0-9.]+) p95 ([0-9.]+) p99 ([0-9.]+) ms.*/\1 \2 \3/p' "$f" | tail -n 1 || true)"
  if [ -n "$line" ]; then
    read -r p50 p95 p99 <<<"$line"
  else
    p50=n/a; p95=n/a; p99=n/a
  fi
  printf '%s\n' "$p50" "$p95" "$p99"
}

# metric <metrics-file> <key> -> value, or n/a when the file or key is missing
metric() {
  local f="$1" key="$2" v
  if [ ! -r "$f" ]; then
    printf 'n/a'
    return
  fi
  v="$(awk -v k="$key" '$1 == k { print $2; exit }' "$f" || true)"
  if [ -n "$v" ]; then printf '%s' "$v"; else printf 'n/a'; fi
}

is_num() {
  case "$1" in
    ''|n/a|unknown) return 1 ;;
    *) printf '%s' "$1" | grep -Eq '^-?[0-9]+([.][0-9]+)?([eE][+-]?[0-9]+)?$' ;;
  esac
}

pct() {
  local a="$1" b="$2"
  if ! is_num "$a" || ! is_num "$b"; then
    printf 'n/a'
    return
  fi
  awk -v a="$a" -v b="$b" 'BEGIN {
    if (a == 0) { if (b == 0) print "+0.0%"; else print "n/a" }
    else printf "%+.1f%%", 100.0 * (b - a) / a
  }'
}

row() {
  printf '%-36s %16s %16s %14s\n' "$1" "$2" "$3" "$(pct "$2" "$3")"
}

row_text() {
  printf '%-36s %16s %16s %14s\n' "$1" "$2" "$3" "-"
}

# players_from_metrics <file> -> xenofauna_players, or n/a
players_from_metrics() {
  metric "$1" "xenofauna_players"
}

# per_player <metrics-file> <counter-key> <players> -> counter / players
per_player() {
  local f="$1" key="$2" players="$3" v
  v="$(metric "$f" "$key")"
  if ! is_num "$v" || ! is_num "$players" || [ "$players" = "0" ]; then
    printf 'n/a'
    return
  fi
  awk -v v="$v" -v p="$players" 'BEGIN { printf "%.0f", v / p }'
}

a_bot="$A/bot.txt"
b_bot="$B/bot.txt"
a_metrics="$A/metrics-after.txt"
b_metrics="$B/metrics-after.txt"

a_players="$(bot_value "$a_bot" 's/^ *([0-9]+) players \|.*/\1/p')"
b_players="$(bot_value "$b_bot" 's/^ *([0-9]+) players \|.*/\1/p')"
a_verdict="$(bot_value "$a_bot" 's/^ *[0-9]+ players \| ([A-Z]+) \|.*/\1/p')"
b_verdict="$(bot_value "$b_bot" 's/^ *[0-9]+ players \| ([A-Z]+) \|.*/\1/p')"
a_tick="$(bot_parts "$a_bot")"
b_tick="$(bot_parts "$b_bot")"
mapfile -t a_tick_parts <<<"$a_tick"
mapfile -t b_tick_parts <<<"$b_tick"
a_tp50="${a_tick_parts[0]:-n/a}"
a_tp95="${a_tick_parts[1]:-n/a}"
a_tp99="${a_tick_parts[2]:-n/a}"
b_tp50="${b_tick_parts[0]:-n/a}"
b_tp95="${b_tick_parts[1]:-n/a}"
b_tp99="${b_tick_parts[2]:-n/a}"

a_input="$(bot_value "$a_bot" 's/.*input p95 ([0-9.]+) ms.*/\1/p')"
b_input="$(bot_value "$b_bot" 's/.*input p95 ([0-9.]+) ms.*/\1/p')"
a_vis="$(bot_value "$a_bot" 's/.*vis ([0-9.]+)%.*/\1/p')"
b_vis="$(bot_value "$b_bot" 's/.*vis ([0-9.]+)%.*/\1/p')"
a_moves="$(bot_value "$a_bot" 's/.*moves ([0-9]+) uses [0-9]+.*/\1/p')"
b_moves="$(bot_value "$b_bot" 's/.*moves ([0-9]+) uses [0-9]+.*/\1/p')"
a_uses="$(bot_value "$a_bot" 's/.*moves [0-9]+ uses ([0-9]+).*/\1/p')"
b_uses="$(bot_value "$b_bot" 's/.*moves [0-9]+ uses ([0-9]+).*/\1/p')"

conformance() {
  local f="$1"
  if grep -q '^CONFORMANT:' "$f"; then
    printf 'CONFORMANT'
  elif grep -q '^NOT CONFORMANT:' "$f"; then
    printf 'NOT CONFORMANT'
  else
    printf 'unknown'
  fi
}

a_conf="$(conformance "$a_bot")"
b_conf="$(conformance "$b_bot")"

# Metrics per player use the bot's player count, falling back to the gauge.
a_players_metrics="$(players_from_metrics "$a_metrics")"
b_players_metrics="$(players_from_metrics "$b_metrics")"
if is_num "$a_players"; then a_players_den="$a_players"; else a_players_den="$a_players_metrics"; fi
if is_num "$b_players"; then b_players_den="$b_players"; else b_players_den="$b_players_metrics"; fi

a_name="$(basename "$A")"
b_name="$(basename "$B")"

printf 'bench diff: A=%s  B=%s\n\n' "$A" "$B"
printf '%-36s %16s %16s %14s\n' "metric" "$a_name" "$b_name" "delta"
printf '%-36s %16s %16s %14s\n' "------------------------------------" "----------------" "----------------" "--------------"

row "tick jitter p50 (ms)" "$a_tp50" "$b_tp50"
row "tick jitter p95 (ms)" "$a_tp95" "$b_tp95"
row "tick jitter p99 (ms)" "$a_tp99" "$b_tp99"
row "input latency p95 (ms)" "$a_input" "$b_input"
row "visibility (%)" "$a_vis" "$b_vis"
row "moves" "$a_moves" "$b_moves"
row "uses" "$a_uses" "$b_uses"
row "players" "$a_players" "$b_players"
row_text "verdict" "$a_verdict" "$b_verdict"
row_text "conformance" "$a_conf" "$b_conf"

printf '\n'
printf '%-36s %16s %16s %14s\n' "server metrics (metrics-after)" "$a_name" "$b_name" "delta"
printf '%-36s %16s %16s %14s\n' "------------------------------------" "----------------" "----------------" "--------------"

row "tick p95 (us)" \
  "$(metric "$a_metrics" "xenofauna_tick_p95_microseconds")" \
  "$(metric "$b_metrics" "xenofauna_tick_p95_microseconds")"
row "tick p99 (us)" \
  "$(metric "$a_metrics" "xenofauna_tick_p99_microseconds")" \
  "$(metric "$b_metrics" "xenofauna_tick_p99_microseconds")"
row "phase snapshot p95 (us)" \
  "$(metric "$a_metrics" "xenofauna_phase_snapshot_p95_microseconds")" \
  "$(metric "$b_metrics" "xenofauna_phase_snapshot_p95_microseconds")"
row "process cpu (s)" \
  "$(metric "$a_metrics" "xenofauna_process_cpu_seconds")" \
  "$(metric "$b_metrics" "xenofauna_process_cpu_seconds")"
row "heap inuse (bytes)" \
  "$(metric "$a_metrics" "xenofauna_heap_inuse_bytes")" \
  "$(metric "$b_metrics" "xenofauna_heap_inuse_bytes")"
row "goroutines" \
  "$(metric "$a_metrics" "xenofauna_goroutines")" \
  "$(metric "$b_metrics" "xenofauna_goroutines")"
row "reliable resends total" \
  "$(metric "$a_metrics" "xenofauna_reliable_resends_total")" \
  "$(metric "$b_metrics" "xenofauna_reliable_resends_total")"
row "reliable backlog (bytes)" \
  "$(metric "$a_metrics" "xenofauna_reliable_backlog_bytes")" \
  "$(metric "$b_metrics" "xenofauna_reliable_backlog_bytes")"
row "bytes out / player" \
  "$(per_player "$a_metrics" "xenofauna_bytes_out_total" "$a_players_den")" \
  "$(per_player "$b_metrics" "xenofauna_bytes_out_total" "$b_players_den")"
row "datagrams out / player" \
  "$(per_player "$a_metrics" "xenofauna_datagrams_out_total" "$a_players_den")" \
  "$(per_player "$b_metrics" "xenofauna_datagrams_out_total" "$b_players_den")"

if [ "$FAIL_REGRESSION" -eq 1 ]; then
  regressed=0
  for pair in "p95:$a_tp95:$b_tp95" "p99:$a_tp99:$b_tp99"; do
    name="${pair%%:*}"
    rest="${pair#*:}"
    a="${rest%%:*}"
    b="${rest#*:}"
    if ! is_num "$a" || ! is_num "$b"; then
      continue
    fi
    if awk -v a="$a" -v b="$b" 'BEGIN { exit !(b > a * 1.2) }'; then
      regressed=1
      printf '\nREGRESSION: tick %s %.0f -> %.0f ms (%s)\n' "$name" "$a" "$b" "$(pct "$a" "$b")" >&2
    fi
  done
  if [ "$regressed" -ne 0 ]; then
    exit 1
  fi
fi
