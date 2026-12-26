#!/usr/bin/env bash
# harness v2: usage: run-local.sh LABEL ENTRY_DIR MODE(check|ramp|hold) [KEY=VAL server env ...]
# ENTRY_DIR must contain ${PUBDIR:-publish}/<BINNAME>. BINNAME defaults to FantasyPilotMike; use ChristmasKrampus for the new server.
# env knobs: SERVER_CPUS(4-7) BOT_CPUS(0-3,8-15) PROCCOUNT(8) QUOTA(e.g. 320%) SEED BOTSEED START MAX COUNT SECS
set -uo pipefail
LABEL=$1; ENTRY=$2; MODE=$3; shift 3
ROOT=/home/michael-dileo/source/mmo-server-challenge
OUT=${OUT:-/tmp/claude-1000/krampus-runs}; mkdir -p "$OUT"; BINNAME=${BINNAME:-FantasyPilotMike}
ulimit -n 1000000 2>/dev/null || true
exec 9>/tmp/claude-1000/ramp.lock
flock 9
SERVER_CPUS=${SERVER_CPUS:-4-7}; BOT_CPUS=${BOT_CPUS:-0-3,8-15}
SEED=${SEED:-$(( (RANDOM << 15 | RANDOM) % 1000000000 + 1 ))}; BOTSEED=${BOTSEED:-$(( (RANDOM << 15 | RANDOM) + 1 ))}
PROCCOUNT=${PROCCOUNT:-8}
if ss -uln | grep -q ':7000 '; then echo "port 7000 busy, refusing to start" >&2; exit 9; fi
echo "seed=$SEED botseed=$BOTSEED procs=$PROCCOUNT quota=${QUOTA:-none} cpus=$SERVER_CPUS" > $OUT/$LABEL-meta.txt
Q=(); [ -n "${QUOTA:-}" ] && Q=(-p CPUQuota=$QUOTA)
(cd $ENTRY/${PUBDIR:-publish} && exec systemd-run --user --scope -q "${Q[@]}" taskset -c $SERVER_CPUS env -i HOME="$HOME" PATH=/usr/bin:/bin LANG=C.UTF-8 HOTSPOT_SEED=$SEED PORT=7000 \
  DOTNET_ENVIRONMENT=Production ASPNETCORE_ENVIRONMENT=Production Features__LogTickTelemetry=false DOTNET_NOLOGO=1 DOTNET_PROCESSOR_COUNT=$PROCCOUNT \
  DOTNET_HOSTBUILDER__RELOADCONFIGONCHANGE=false DOTNET_EnableDiagnostics=0 TERRAIN=$ENTRY/terrain.txt "$@" ./$BINNAME) > $OUT/$LABEL-server.txt 2>&1 &
SPID=$!
for _ in $(seq 30); do ss -uln | grep -q ':7000 ' && break; kill -0 $SPID 2>/dev/null || { echo "server died" >&2; exit 8; }; sleep 1; done
cd $ROOT
BOT="taskset -c $BOT_CPUS ./target/release/tide-bot --port 7000 --seed $SEED --bot-seed $BOTSEED --transport udp --terrain $ENTRY/terrain.txt --threads 8"
if [ $MODE = check ]; then $BOT --mode check > $OUT/$LABEL-bot.txt 2>&1
elif [ $MODE = hold ]; then $BOT --mode hold --count ${COUNT:-15000} --secs ${SECS:-300} --warmup ${WARMUP:-ramp} > $OUT/$LABEL-bot.txt 2>&1
else $BOT --mode ramp --start ${START:-12000} --step 1000 --step-secs 60 --window 45 --half 500 --max ${MAX:-18000} --out $OUT/$LABEL.json > $OUT/$LABEL-bot.txt 2>&1; fi
echo "exit=$?" >> $OUT/$LABEL-bot.txt
kill $SPID 2>/dev/null; wait $SPID 2>/dev/null
for _ in $(seq 10); do ss -uln | grep -q ':7000 ' || break; sleep 1; done
ss -uln | grep -q ':7000 ' && { echo "port still busy after kill" >&2; exit 7; }
exit 0
