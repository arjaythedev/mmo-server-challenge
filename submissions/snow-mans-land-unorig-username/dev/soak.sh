#!/usr/bin/env bash
# Soak: our server (CPUs 0-7) and tide-bots in hold mode with churn (CPUs 8-15), in one sml-dev container on
# loopback. Every 30 s it samples the server's VmRSS and VmHWM. Run it under netlock.sh.
#   BOT_COUNT (4000) BOT_SECS (1470, judged seconds; joining adds about 30 s) CHURN (0.5 a minute: at 4,000 bots the server keeps about 4,000 leavers' resume tokens, near the 4,096 cap) SEED (42)
# Exits nonzero if tide-bot fails or the server died. Logs go to $LOG_DIR (default: a new temp dir), with a copy of this script: server.log (stderr), bot.log, rss.log ("<s since server start> VmHWM .. VmRSS .. load <VM load averages>").
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
sub="$(dirname "$here")"
WT="$(cd "$sub/../.." && pwd)"
export SEED="${SEED:-42}" BOT_COUNT="${BOT_COUNT:-4000}" BOT_SECS="${BOT_SECS:-1470}" CHURN="${CHURN:-0.5}"
LOG_DIR="${LOG_DIR:-$(mktemp -d)}"
mkdir -p "$LOG_DIR"
LOG_DIR="$(cd "$LOG_DIR" && pwd)"
cp "$0" "$LOG_DIR/soak.sh" # the script that made these logs
echo "logs: $LOG_DIR (bots $BOT_COUNT, $BOT_SECS s, churn $CHURN, seed $SEED)"
if ! docker image inspect sml-dev >/dev/null 2>&1; then
  docker build -t sml-dev -f "$here/Dockerfile" "$sub"
fi
exec docker run --rm --init --name "${NAME:-sml-soak}" --ulimit nofile=1048576:1048576 \
  -v "$WT:/repo" -v "${SML_TARGET:-sml-target}":/target -v sml-cargo:/home/entrant/.cargo -v "$LOG_DIR:/logs" \
  -e CARGO_TARGET_DIR=/target -e SEED -e BOT_COUNT -e BOT_SECS -e CHURN \
  -u entrant -w "/repo/submissions/$(basename "$sub")" sml-dev bash -c '
set -euo pipefail
cargo build --release --locked -p snow-mans-land-server
cargo build --release --locked --manifest-path /repo/Cargo.toml -p tide-bot
# stop the server and sampler on any exit, keeping the exit status (bash must not take its own SIGTERM)
trap "rc=\$?; trap \"\" TERM; kill 0; exit \$rc" EXIT
taskset -c 0-7 /target/release/snow-mans-land-server --port 7100 --seed "$SEED" --terrain terrain.txt 2> /logs/server.log &
srv=$!
SECONDS=0
sample() { echo "$SECONDS $(grep -E "^Vm(HWM|RSS)" /proc/$srv/status | tr -s " \t\n" "  ")load $(cut -d" " -f1-3 /proc/loadavg)"; }
: > /logs/rss.log
(while kill -0 $srv 2>/dev/null; do sample; sleep 30; done) >> /logs/rss.log &
sleep 1
taskset -c 8-15 /target/release/tide-bot --port 7100 --seed "$SEED" --terrain terrain.txt --mode hold --warmup instant \
  --count "$BOT_COUNT" --secs "$BOT_SECS" --churn "$CHURN" --threads 8 > /logs/bot.log 2>&1 || { rc=$?; echo "tide-bot exit $rc" >> /logs/bot.log; }
sample >> /logs/rss.log
kill -0 $srv || { echo "server had exited" >> /logs/bot.log; rc=1; }
exit ${rc:-0}
'
