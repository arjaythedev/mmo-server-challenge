#!/bin/sh
# Developer acceptance suite. Never run as part of the scored server path.
# Usage: sh tools/check-release.sh [--client-only | --server-only | BRIDGE_URL]
set -eu
cd "$(dirname "$0")/.."
client=1
server=1
bridge=""
case "${1:-}" in
    --client-only) client=1;server=0 ;;
    --server-only) client=0;server=1 ;;
    "") ;;
    --*) echo "Usage: $0 [--client-only | --server-only | BRIDGE_URL]" >&2;exit 2 ;;
    *) bridge="$1" ;;
esac
if [ "$#" -gt 1 ]; then echo "Too many arguments." >&2;exit 2;fi
passed=0
failed=0
run_check() {
    printf '\n--- %s ---\n' "$*"
    if "$@"; then
        passed=$((passed+1))
    else
        status=$?
        printf 'FAILED (exit %s): %s\n' "$status" "$*" >&2
        failed=$((failed+1))
    fi
}
if [ "$client" -eq 1 ]; then
    if command -v node >/dev/null 2>&1 && node -e 'if(Number(process.versions.node.split(".")[0])<22)throw Error("Node.js 22+ required")'; then
        for test in tools/check-*.mjs; do run_check node "$test"; done
    else
        printf 'FAILED: Node.js 22+ is required for client tests.\n' >&2
        failed=$((failed+1))
    fi
fi
if [ "$server" -eq 1 ]; then
    if command -v cargo >/dev/null 2>&1; then
        run_check cargo test --release --locked
        run_check cargo test --release --locked -p tide-server --features devtools
    else
        printf 'FAILED: Cargo is required for the submission Rust tests.\n' >&2
        failed=$((failed+1))
    fi
fi
if [ -n "$bridge" ]; then
    if [ "$failed" -eq 0 ]; then
        run_check python3 tools/bridge_smoke.py "$bridge"
        run_check python3 tools/bridge_multiplayer.py "$bridge"
    else
        printf 'Skipping live bridge smoke tests because earlier checks failed.\n' >&2
    fi
fi
printf '\nAcceptance summary: %s passed, %s failed.\n' "$passed" "$failed"
[ "$failed" -eq 0 ]
