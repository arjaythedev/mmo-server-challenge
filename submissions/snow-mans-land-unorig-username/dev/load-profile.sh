#!/usr/bin/env bash
# Run inside the sml-dev container (via dev/run.sh). Server stderr profile lines go to stdout,
# bot output is prefixed "[bot]". Tee the whole thing to an evidence log on the host.
set -euo pipefail
cd /repo
cargo build --release -p tide-server -p tide-bot
ulimit -n 524288  # container soft limit is 1024, which caps the bots at ~1015 sockets
bin=/target/release
taskset -c 0-5 $bin/tide-server --port 7000 --ports 16 --transport udp --terrain none 2>&1 &
srv=$!
trap 'kill $srv 2>/dev/null || true' EXIT
sleep 2
taskset -c 6-11 $bin/tide-bot --port 7000 --seed 42 --transport udp --mode hold \
  --count 6000 --secs 240 --warmup instant --threads 6 2>&1 | sed -u 's/^/[bot] /'
sleep 1
