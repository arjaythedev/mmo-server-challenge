#!/usr/bin/env bash
# Formal verification of the routines that carry contracts (requires /
# ensures), with `p3 verify` and an SMT solver (z3 or cvc5 on the PATH).
# Needs p3 0.1.5-rc.2 or later (the version install.sh pins): 0.1.5-rc.1
# cannot follow typecasts such as Integer(x), which SessMapGet and
# RollUseOutcome use. Development only: not part of install.sh, build.sh or
# run.sh, and the release build compiles the contracts out.
#
#   ./verify.sh            check every unit; exit 1 if a check fails or a
#                          routine listed in PROVED is no longer proved
#   P3_BIN=/path/to/p3 ./verify.sh
#
# A routine the verifier cannot handle yet (Single arithmetic, pointers,
# writes to dynamic arrays, ...) is reported "unknown"; that is not a failure.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"

P3_BIN="${P3_BIN:-$(command -v p3 || true)}"
if [ -z "$P3_BIN" ]; then
  echo "verify.sh: p3 not found (set P3_BIN)" >&2
  exit 2
fi
USAGE="$("$P3_BIN" verify 2>&1 || true)"
if [[ "$USAGE" != *"usage: p3 verify"* ]]; then
  echo "verify.sh: $("$P3_BIN" --version | head -1) has no 'verify' command (needs p3 0.1.5-rc.2 or later)" >&2
  exit 2
fi

# Routines that must stay proved: <unit>:<routine>
PROVED=(
  udp_server:SkipThisTick
  udp_server:AllocPlayerSlot
  udp_server:GridEntryLive
  udp_server:SessMapGet
  udp_server:InitNearBits
  core_rules:RollUseOutcome
  core_rules:HotAt
  core_rules:SnapHotspot
)

OUT="$(mktemp)"
trap 'rm -f "$OUT"' EXIT
STATUS=0
for UNIT in wire_proto core_rules udp_server; do
  if ! "$P3_BIN" verify --mode=objfpc -I "$HERE/src" "$HERE/src/$UNIT.pas" > "$OUT.$UNIT" 2>&1; then
    STATUS=1
  fi
  # proved and failed routines; a failure is followed by the values that break it
  awk '/: +proved /{print} /: +failed /{print; if ((getline l) > 0 && l ~ /^ +when /) print l}' "$OUT.$UNIT" | sed "s#$HERE/##"
  echo "$UNIT: $(tail -1 "$OUT.$UNIT" | sed 's/^p3 verify: //')"
done

for ENTRY in "${PROVED[@]}"; do
  UNIT="${ENTRY%%:*}"; NAME="${ENTRY#*:}"
  if ! grep -qE ": +proved +$NAME \(" "$OUT.$UNIT"; then
    echo "verify.sh: $NAME in $UNIT.pas is no longer proved:" >&2
    grep -E " $NAME:? " "$OUT.$UNIT" | sed "s#$HERE/##" >&2 || true
    STATUS=1
  fi
done
rm -f "$OUT".*

if [ "$STATUS" -eq 0 ]; then echo "verify.sh: ok"; else echo "verify.sh: FAILED" >&2; fi
exit "$STATUS"
