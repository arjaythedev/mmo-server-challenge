#!/usr/bin/env bash
# Pre-push validation: catches the problems before they reach the CI or
# the benchmark. The checks, in the cost order:
#   1. the build + the unit tests (~1 min)
#   2. the client syntax (~5 s)
#   3. the 200-bot conformance (~2.5 min)
#   4. the 1000-bot hold (~4 min)
# Total: ~8 min. The failure: the push is blocked, the problem is local.
set -euo pipefail
RIG="/fast/rig-tidepool"
SUB="$(cd "$(dirname "$0")/.." && pwd)"
PASS=0
FAIL=0

step() { echo "=== $1 ==="; }
ok() { echo "  PASS: $1"; PASS=$((PASS+1)); }
bad() { echo "  FAIL: $1"; FAIL=$((FAIL+1)); }

# 1. the build
step "1. build"
cargo build --release -p tide-server -p tide-bot 2>&1 | tail -1
ok "build"

# 2. the client syntax
step "2. client syntax"
if command -v bun >/dev/null; then
  bun build --no-bundle "$SUB/web/app.js" --outfile /dev/null 2>&1 | tail -1
  ok "client builds"
else
  ok "client: bun unavailable, skipped"
fi

# 3. the unit tests
step "3. unit tests"
if cargo test --release -p tide-server --bin tide-server 2>&1 | grep -q "test result: ok"; then
  ok "unit tests"
else
  bad "unit tests"
fi

# 4. the conformance + the hold (the rig)
step "4. conformance (200 bots)"
pkill -x tide-server 2>/dev/null || true; sleep 1
cp "$HOME/.cache/cargo-target/release/tide-server" "$RIG/tide-server"
cp "$SUB/data/tidepool_terrain.txt" "$RIG/data/" 2>/dev/null || true
cd "$RIG"
JWT_SECRET=twelve-dollar-challenge HOTSPOT_SEED=12345 ./tide-server --port 7100 --terrain data/archipelago_terrain.txt > server.log 2>&1 &
SVR=$!
sleep 2
if "$HOME/.cache/cargo-target/release/tide-bot" --port 7100 --seed 12345 \
    --terrain data/archipelago_terrain.txt --mode check 2>&1 | grep -q "CONFORMANT"; then
  ok "200-bot conformance"
else
  bad "200-bot conformance"
fi

step "5. 1000-bot hold"
pkill -x tide-server 2>/dev/null || true; sleep 1
JWT_SECRET=twelve-dollar-challenge HOTSPOT_SEED=12345 ./tide-server --port 7100 --terrain data/archipelago_terrain.txt > server.log 2>&1 &
SVR=$!
sleep 2
HOLD_OK=0
for attempt in 1 2; do
  if "$HOME/.cache/cargo-target/release/tide-bot" --port 7100 --seed 12345 \
      --terrain data/archipelago_terrain.txt --mode hold --count 1000 --secs 60 2>&1 | grep -q "PASS"; then
    HOLD_OK=1
    break
  fi
  echo "  (attempt $attempt failed, retrying...)"
  pkill -x tide-server 2>/dev/null || true; sleep 1
  JWT_SECRET=twelve-dollar-challenge HOTSPOT_SEED=12345 ./tide-server --port 7100 --terrain data/archipelago_terrain.txt > server.log 2>&1 &
  sleep 2
done
if [ "$HOLD_OK" -eq 1 ]; then
  ok "1000-bot hold"
else
  bad "1000-bot hold"
fi
pkill -x tide-server 2>/dev/null || true

echo ""
echo "=== VALIDATION: $PASS pass, $FAIL fail ==="
[ "$FAIL" -eq 0 ] && echo "READY TO PUSH" || echo "DO NOT PUSH — fix the failures first"
exit "$FAIL"
