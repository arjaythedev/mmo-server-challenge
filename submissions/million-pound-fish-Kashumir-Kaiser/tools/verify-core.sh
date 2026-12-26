#!/bin/sh
# Development-only: run proofs, regenerate C, check source drift and test kernels.
set -eu
cd "$(dirname "$0")/.."
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT HUP INT TERM
python3 tools/verify-current.py
(cd verified && lean --run Adaptive.lean) > "$tmp/adaptive_policy.rs"
cmp crates/server/src/game/adaptive_policy.rs "$tmp/adaptive_policy.rs"
(cd verified && lean Current.lean && lean InteractionSleep.lean && lean NativeBounds.lean && lean Fanout.lean)
(cd verified && lean --run CoreRules.lean) > "$tmp/core_rules.h"
cmp verified/core_rules.h "$tmp/core_rules.h"
python3 - "$tmp/core_rules.h" <<'PY'
import json, re, sys
from pathlib import Path
c = json.loads(Path("data/core.json").read_text())
w,t = c["world"],c["terrain"]
constants = dict((k,int(v)) for k,v in re.findall(r"^#define MPF_(\w+) (\d+)u$", Path(sys.argv[1]).read_text(), re.M))
expected = {"WORLD_SIZE":w["size"],"TICK_HZ":w["tick_hz"],"SPEED":w["speed"],
            "STEP":w["speed"]/w["tick_hz"],"CELL":t["cell"],"GRID":t["grid"],
            "LAYERS":t["layers"],"NEAR":w["near"],"ENTRY":w["aoi"],
            "KEEP":w["aoi_keep"],"PHASES":w["far_every"],"NEAR_SQ":w["near"]**2,
            "ENTRY_SQ":w["aoi"]**2,"KEEP_SQ":w["aoi_keep"]**2}
for k,v in expected.items():
    assert constants[k] == v,(k,constants[k],v)
assert constants["DGRAM_MAX"] == 1400 and constants["DATA_HDR"] == 21
assert constants["STATE_HDR"] == 9 and constants["STATE_RECORD"] == 13
print("Core JSON parity: PASS")
PY
"${CC:-cc}" -O3 -std=c11 -Wall -Wextra -Werror -fno-fast-math -ffp-contract=off \
    -I"$tmp" verified/check_generated.c -o "$tmp/check"
"$tmp/check"

sh tools/verify-native.sh "$@"
