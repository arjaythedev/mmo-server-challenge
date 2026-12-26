#!/bin/sh
# Isolated local test server. Never overwrite target/release/tide-server.
set -eu
cd "$(dirname "$0")"
port="${DEV_PORT:-7100}"
web_port="${DEV_WEB_PORT:-8091}"
case "${1:-}" in
    ""|--server-only) ;;
    *) echo "Usage: bash dev.sh [--server-only]" >&2; exit 2 ;;
esac
cargo build --release --locked -p tide-server --features devtools --target-dir target/devtools
cp terrain.txt web/terrain.txt
if [ "${1:-}" = "--server-only" ]; then
    exec ./target/devtools/release/tide-server --dev --bind 127.0.0.1 --port "$port" --terrain terrain.txt
fi
bridge=../../target/release/tide-bridge
if [ ! -x "$bridge" ]; then
    cargo build --release --locked --manifest-path ../../Cargo.toml -p tide-bridge
fi
server_pid=
bridge_pid=
cleanup() {
    if [ -n "$bridge_pid" ]; then kill "$bridge_pid" 2>/dev/null || :; fi
    if [ -n "$server_pid" ]; then kill "$server_pid" 2>/dev/null || :; fi
    if [ -n "$bridge_pid" ]; then wait "$bridge_pid" 2>/dev/null || :; fi
    if [ -n "$server_pid" ]; then wait "$server_pid" 2>/dev/null || :; fi
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
./target/devtools/release/tide-server --dev --bind 127.0.0.1 --port "$port" --terrain terrain.txt &
server_pid=$!
sleep 1
kill -0 "$server_pid" 2>/dev/null || { echo "Dev server failed to start" >&2; exit 1; }
TIDE_SERVER="127.0.0.1:$port" "$bridge" --listen "127.0.0.1:$web_port" --web web --data data &
bridge_pid=$!
printf '\nLOCAL DEV: http://127.0.0.1:%s (Ctrl+C to stop both processes)\n' "$web_port"
wait "$bridge_pid"
