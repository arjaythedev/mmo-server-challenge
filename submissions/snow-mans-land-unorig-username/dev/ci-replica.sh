#!/usr/bin/env bash
# Local replica of the "submission" job in .github/workflows/ci.yml, on a 4-CPU slice
# (CI runners have 4 vCPUs). Run dev/build-tools.sh first: tide-bot comes from the sml-target volume.
#   dev/ci-replica.sh [extra tide-bot args, e.g. --churn 0.3]
#   dev/ci-replica.sh --parse-only <saved bot.log>   (dev only: no box, just the checklist on that log)
# Exit 0 only if every checklist row is PASS. Logs go to $LOG_DIR (default: a new temp dir).
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
sub="$(dirname "$here")"
WT="$(cd "$sub/../.." && pwd)"
ENTRY="submissions/$(basename "$sub")"
# parse-only is opt-in by flag only; parse_log is always reset, so no inherited variable can turn it on
box="sml-ci-box-$$" srv_pid="" parse_log=""
cleanup() {
  local rc=$?
  if [ -n "$srv_pid" ]; then kill "$srv_pid" 2>/dev/null || true; fi
  [ -n "$parse_log" ] || docker rm -f "$box" >/dev/null 2>&1 || true
  echo "rc=$rc"
}
trap cleanup EXIT
# so rc= shows the signal, not the last command's status (bash runs these after the current step ends)
trap 'exit 130' INT
trap 'exit 143' TERM
if [ "${1:-}" = "--parse-only" ]; then
  parse_log="${2:?--parse-only needs a saved bot.log}"
  shift 2
  LOG_DIR="${LOG_DIR:-$(dirname "$parse_log")}"
fi
LOG_DIR="${LOG_DIR:-$(mktemp -d)}"
mkdir -p "$LOG_DIR"
srv_log="$LOG_DIR/server.log" bot_log="${parse_log:-$LOG_DIR/bot.log}"
tail_log() { [ ! -s "$srv_log" ] || { echo "--- submission server log ---"; tail -n 100 "$srv_log"; }; }
fail() { echo "ERROR: $*"; tail_log; exit 1; }

# Checklist: one line per group of the bot's rows. A group passes only if it has exactly the expected
# number of rows and every one is PASS (NOT RUN fails, as in the bot).
check() { # label, expected rows, bot row names (ERE)
  local rows not_pass n
  rows=$(sed -n '/^CONFORMANCE CHECK/,$p' "$bot_log" | grep -E "^  (PASS|FAIL|NOT RUN) +($3) " || true)
  not_pass=$(grep -v '^  PASS' <<<"$rows" || true)
  n=$(grep -c . <<<"$rows" || true)
  if [ "$n" -ne "$2" ] || [ -n "$not_pass" ]; then
    bad=$((bad + 1))
    if [ "$n" -ne "$2" ]; then printf '  FAIL  %-20s %s of %s rows in the bot output\n' "$1" "$n" "$2"; fi
    if [ -n "$not_pass" ]; then printf '  FAIL  %-20s %s\n' "$1" "$not_pass"; fi
  elif [ "$n" -eq 1 ]; then printf '  PASS  %-20s %s\n' "$1" "$(sed -E 's/^  PASS +//' <<<"$rows")"
  else printf '  PASS  %-20s all %s rows PASS\n' "$1" "$n"; fi
}
checklist() {
  bad=0
  echo
  echo "CI REPLICA CHECKLIST ($ENTRY, tide-bot args: ${*:-none})"
  check "connected" 1 "players connected"
  check "jitter" 1 "tick timing"
  check "coverage" 1 "20 ticks a second"
  check "missed ticks" 1 "missed ticks \+ drops"
  check "latency" 1 "input latency"
  check "visibility" 1 "visibility"
  check "over-sharing" 1 "nobody beyond 155 units"
  # 15 rows on an open map; a terrain map with locked layers adds a 16th (locked LAYER), so update the count
  check "exact rules" 15 "terrain map valid|positions exact|movement exact|move acks|hotspot position|hotspot announced|USE balances exact|USE answered in 2 ticks|USE answered within 2 s|too-early USE rejected|layer switches exact|terrain respected|illegal LAYER rejected|LAYER reject reasons|locked LAYER rejected \(17\)|legal actions accepted"
  check "protocol violations" 1 "valid frames and datagrams"
  check "odds" 1 "USE odds within 5 sigma"
  if [ "$bot_rc" -ne 0 ]; then bad=$((bad + 1)); echo "  FAIL  tide-bot exit code   $bot_rc"; fi
  if [ "$bad" -ne 0 ]; then
    echo "CI REPLICA: FAIL ($bad)"
    tail_log
    exit 1
  fi
  echo "CI REPLICA: PASS"
}
echo "logs: $LOG_DIR"
if [ -n "$parse_log" ]; then
  echo "parse only: $parse_log (tide-bot exit code not checked)"
  bot_rc=0
  checklist "$@"
  exit 0
fi
docker run --rm -v "${SML_TARGET:-sml-target}":/t:ro ubuntu:24.04 test -x /t/release/tide-bot ||
  fail "no tide-bot in the sml-target volume: run dev/build-tools.sh"

# "Start a clean Ubuntu 24.04 box". CI mounts the checkout writable at /repo; we copy in the files a
# commit would hold instead, so no build output lands in the worktree. tide-bot stays outside /repo.
echo "starting a clean ubuntu:24.04 box: $box"
docker run -d --name "$box" --cpuset-cpus=0-3 --network host --ulimit nofile=1000000:1000000 \
  -v "${SML_TARGET:-sml-target}":/tools:ro ubuntu:24.04 sleep infinity >/dev/null
docker exec "$box" bash -c 'export DEBIAN_FRONTEND=noninteractive; apt-get update -qq && apt-get install -y -qq --no-install-recommends ca-certificates curl wget git gnupg xz-utils python3 iproute2 procps sudo lsb-release >/dev/null'
docker exec "$box" useradd -m -u "$(id -u)" -s /bin/bash entrant
docker exec "$box" install -d -o entrant -g entrant /repo
# shortcut: a tracked file deleted without `git rm` makes tar fail; git rm or restore it first
(cd "$WT" && git ls-files -co --exclude-standard -z | COPYFILE_DISABLE=1 tar --null -T - --no-xattrs --no-mac-metadata -cf -) |
  docker exec -i -u entrant "$box" tar -xf - -C /repo
# "Detect submission folder": the required files
for req in install.sh build.sh run.sh README.md; do
  docker exec "$box" test -f "/repo/$ENTRY/$req" || fail "Missing required file: $ENTRY/$req"
done

# "install.sh (root)", then "build.sh (normal user, 10-minute limit)"
docker exec -w "/repo/$ENTRY" -e DEBIAN_FRONTEND=noninteractive "$box" bash ./install.sh || fail "install.sh failed"
docker exec -u entrant -e HOME=/home/entrant -w "/repo/$ENTRY" "$box" timeout 600 bash ./build.sh ||
  fail "build.sh failed or took longer than 10 minutes (see the output above)."
docker exec "$box" test -f "/repo/$ENTRY/web/index.html" || fail "Missing required browser client at $ENTRY/web/index.html"

# "Run conformance check against submission"
docker exec -u entrant -e HOME=/home/entrant -e HOTSPOT_SEED=42 -e PORT=7000 -w "/repo/$ENTRY" "$box" bash ./run.sh > "$srv_log" 2>&1 &
srv_pid=$!
ready=0
for _ in $(seq 1 30); do
  kill -0 "$srv_pid" 2>/dev/null || fail "run.sh exited prematurely."
  # grep inside the box: a grep -q under the host's pipefail could SIGPIPE ss and read as "not ready"
  if docker exec "$box" sh -c "ss -uln | grep -q ':7000 '"; then ready=1; break; fi
  sleep 1
done
[ "$ready" -eq 1 ] || fail "Server did not bind UDP port 7000 within 30 seconds."
terrain=()
if docker exec "$box" test -f "/repo/$ENTRY/terrain.txt"; then terrain=(--terrain "/repo/$ENTRY/terrain.txt"); fi
# CI runs tide-bot on the runner beside the box; here it shares the box's 4 CPUs
set +e
docker exec "$box" taskset -c 0-3 /tools/release/tide-bot --port 7000 --seed 42 --transport udp ${terrain[@]+"${terrain[@]}"} \
  --mode check --count 200 --secs 120 "$@" 2>&1 | tee "$bot_log"
bot_rc=${PIPESTATUS[0]}
set -e
kill -0 "$srv_pid" 2>/dev/null || echo "WARNING: run.sh had exited by the end of the bot run"

checklist "$@"
