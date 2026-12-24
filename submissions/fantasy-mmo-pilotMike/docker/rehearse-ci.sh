#!/usr/bin/env bash
# Rehearse official CI packaging: stock ubuntu:24.04, install.sh as root,
# build.sh as a normal user (10-minute cap), then boot run.sh.
# This is not an egress-capacity run. docker/Dockerfile remains the prebuilt
# sendmmsg smoke image.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
ENTRY="$(cd "$HERE/.." && pwd)"
REPO="$(cd "$ENTRY/../.." && pwd)"
REL_ENTRY="submissions/fantasy-mmo-pilotMike"
NAME="${FPM_REHEARSE_NAME:-fpm-m7-rehearse}"

cleanup() {
  docker rm -f "$NAME" >/dev/null 2>&1 || true
}
trap cleanup EXIT

docker rm -f "$NAME" >/dev/null 2>&1 || true
docker run -d --name "$NAME" --platform linux/amd64 \
  --ulimit nofile=1000000:1000000 \
  -v "$REPO:/repo" \
  ubuntu:24.04 sleep infinity

docker exec "$NAME" bash -c \
  'export DEBIAN_FRONTEND=noninteractive; apt-get update -qq && apt-get install -y -qq --no-install-recommends ca-certificates curl wget git gnupg xz-utils python3 iproute2 procps sudo lsb-release >/dev/null'
docker exec "$NAME" useradd -m -u "$(id -u)" -s /bin/bash entrant

echo "== install.sh (root) =="
docker exec -w "/repo/$REL_ENTRY" -e DEBIAN_FRONTEND=noninteractive "$NAME" bash ./install.sh

echo "== build.sh (entrant, 10-minute limit) =="
START=$(date +%s)
if ! docker exec -u entrant -e HOME=/home/entrant -w "/repo/$REL_ENTRY" "$NAME" timeout 600 bash ./build.sh; then
  echo "ERROR: build.sh failed or took longer than 10 minutes." >&2
  exit 1
fi
END=$(date +%s)
echo "build.sh elapsed $((END - START))s"

if [ ! -f "$ENTRY/web/index.html" ]; then
  echo "ERROR: missing $ENTRY/web/index.html" >&2
  exit 1
fi
if [ ! -x "$ENTRY/publish/ChristmasKrampus" ]; then
  echo "ERROR: missing published binary $ENTRY/publish/ChristmasKrampus" >&2
  exit 1
fi

echo "== run.sh (entrant) =="
docker exec -u entrant -e HOME=/home/entrant -e HOTSPOT_SEED=42 -e PORT=7000 \
  -w "/repo/$REL_ENTRY" "$NAME" bash ./run.sh > /tmp/fpm-m7-run.log 2>&1 &
SRV_PID=$!
READY=0
for i in $(seq 1 30); do
  if ! kill -0 "$SRV_PID" 2>/dev/null; then
    echo "ERROR: run.sh exited prematurely." >&2
    cat /tmp/fpm-m7-run.log >&2 || true
    exit 1
  fi
  if grep -q 'UDP 7000-7015' /tmp/fpm-m7-run.log 2>/dev/null; then
    READY=1
    break
  fi
  sleep 1
done
if [ "$READY" -ne 1 ]; then
  echo "ERROR: server did not log UDP 7000-7015 within 30 seconds." >&2
  cat /tmp/fpm-m7-run.log >&2 || true
  exit 1
fi
echo "run.sh ready:"
grep -E 'FantasyPilotMike|terrain|UDP' /tmp/fpm-m7-run.log || cat /tmp/fpm-m7-run.log
kill "$SRV_PID" 2>/dev/null || true
wait "$SRV_PID" 2>/dev/null || true
echo "rehearsal ok"
