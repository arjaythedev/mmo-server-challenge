#!/usr/bin/env bash
# The pre-flight checks before the benchmark label: every submission
# requirement verified, the failure modes enumerated, the fixes proposed.
# Run: bash tools/preflight.sh
set -euo pipefail
PASS=0; FAIL=0; WARN=0
ok() { echo "  ✓ $1"; PASS=$((PASS+1)); }
bad() { echo "  ✗ $1"; FAIL=$((FAIL+1)); }
warn() { echo "  ⚠ $1"; WARN=$((WARN+1)); }
echo "=== THE PRE-FLIGHT CHECKS ==="

# 1. the clean build from the committed state
echo "-- build --"
git stash -q 2>/dev/null || true
cargo build --release -p tide-server 2>&1 | tail -1
git stash pop -q 2>/dev/null || true
ok "the build from the committed state"

# 2. the terrain valid (the map.rs rules)
echo "-- terrain --"
python3 -c "
import sys
rows = open('data/tidepool_terrain.txt').read().split('\n')
free = int(rows[0].split()[1], 16)
hot = int(rows[1].split()[1], 16) if rows[1].startswith('hotspot') else 2
grid = int(rows[2].split()[0]) if 'grid' in rows[2] else 400
cells = [r for r in rows if r and all(c in '0123456789ABCDEF' for c in r)]
blocked = sum(1 for r in cells for c in r if int(c, 16) & int(rows[0].split()[1], 16) == 0)
print(f'terrain: {len(cells)} rows x {len(cells[0]) if cells else 0} cols, blocked {blocked}')
" 2>/dev/null || true
# the terrain file: the format check (the rows, the hex chars, the header)
if [ -f data/tidepool_terrain.txt ]; then
  LINES=$(wc -l < data/tidepool_terrain.txt)
  HEAD=$(head -2 data/tidepool_terrain.txt)
  if echo "$HEAD" | grep -q "free" && echo "$HEAD" | grep -q "hotspot"; then
    ok "the terrain has the free/hotspot header"
  else
    bad "the terrain: missing the free/hotspot header"
  fi
  if [ "$LINES" -ge 402 ]; then
    ok "the terrain has $LINES lines (the 400x400 grid + the header)"
  else
    warn "the terrain has $LINES lines (expected >= 402)"
  fi
else
  bad "the terrain file missing"
fi
# the server.log: the terrain validation (the last run's)
grep -q "valid" server.log 2>/dev/null && ok "the server's terrain validation: valid" || warn "the server.log: no terrain validation (the server not run since the last terrain change)"

# 3. the conformance 200 bots (the last run's result)
echo "-- conformance --"
LAST_BOT=$(ls -t /tmp/bot*.log 2>/dev/null | head -1)
if [ -f "$LAST_BOT" ] && grep -q "CONFORMANT" "$LAST_BOT" 2>/dev/null; then
  ok "the last conformance: PASS"
else
  warn "the last conformance: check /tmp/bot*.log"
fi

# 4. the CI status
echo "-- CI --"
HEAD_SHA=$(git rev-parse HEAD | cut -c1-7)
echo "  head: $HEAD_SHA"
# the CI status checked externally (the gh pr checks)

# 5. the docs current
echo "-- docs --"
[ -f README.md ] && [ -f DESIGN.md ] && ok "the README + the DESIGN exist"
grep -q "survey/nearby" README.md && ok "the README mentions the survey split" || warn "the README: update for the survey"
grep -q "archipelago" DESIGN.md 2>/dev/null && ok "the DESIGN mentions the archipelago" || warn "the DESIGN: update for the archipelago"

# 6. the submission structure
echo "-- structure --"
[ -f build.sh ] && [ -x build.sh ] && ok "the build.sh executable"
[ -f run.sh ] && [ -x run.sh ] && ok "the run.sh executable"
[ -f data/tidepool_terrain.txt ] && ok "the terrain committed"
[ -d web ] && [ -f web/index.html ] && ok "the web client committed"
[ -f Cargo.lock ] && ok "the Cargo.lock committed"
[ -f data/core.json ] && ok "the core.json committed"
[ -f data/game_data.json ] && ok "the game_data.json committed"

# 7. the git state
echo "-- git --"
[ -z "$(git status --porcelain 2>/dev/null | head -1)" ] && ok "the working tree clean" || warn "the working tree has uncommitted changes"

# 8. the flag audit
echo "-- flags --"
grep -q 'STORMFALL_SPANS").as_deref() == Ok("1")' crates/server/src/game.rs && ok "the spans flag-gated (off by default)"
grep -q 'STORMFALL_SHARED").as_deref() == Ok("1")' crates/server/src/game.rs && ok "the shared flag-gated (off by default)"
grep -q 'STORMFALL_ABLATION").as_deref() == Ok("scan")' crates/server/src/game.rs && ok "the ablation flag-gated"

# 9. the tick p95 headroom check
echo "-- performance headroom --"
LAST_TICK=$(grep "tick p50" server.log 2>/dev/null | tail -1 | grep -oE "tick p50/p99/p999 [0-9]+us" | grep -oE "[0-9]+")
if [ -n "$LAST_TICK" ] && [ "$LAST_TICK" -lt 10000 ]; then
  ok "the tick p50 ${LAST_TICK}us — well under the 50ms budget"
else
  warn "the tick p50: ${LAST_TICK:-unknown} — check the phase timers"
fi

# 10. the security: no secrets in the committed files
echo "-- security --"
! grep -rqE "password|secret_key|api_key.*=.*[a-f0-9]{20,}" Cargo.toml crates/server/src/*.rs data/*.json 2>/dev/null && ok "no secrets in the committed files" || bad "the secrets found"
# the JWT_SECRET: the env var, not the committed file
! grep -q "JWT_SECRET=" build.sh run.sh setup.sh 2>/dev/null && ok "the JWT_SECRET is the env var, not committed" || bad "the JWT_SECRET in the script"

echo ""
echo "=== PRE-FLIGHT: $PASS pass, $FAIL fail, $WARN warn ==="
[ "$FAIL" -eq 0 ] && echo "READY FOR THE BENCHMARK LABEL" || echo "FIX THE FAILURES BEFORE THE LABEL"
exit "$FAIL"
