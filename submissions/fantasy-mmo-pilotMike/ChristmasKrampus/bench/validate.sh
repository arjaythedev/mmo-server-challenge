#!/usr/bin/env bash
# Manager validation levels for ChristmasKrampus. Usage: validate.sh LEVEL LABEL [KEY=VAL server env ...]
#   L0  build.sh + build-krampus.sh + unit tests   (~3 min, no port use)
#   L1  tide-bot --mode check                      (~2 min)  must print CONFORMANT
#   L2  abbreviated ramp: START..START+2000        (~6 min)  START default 8000
#   L3  A/B ramp vs the shipping server, 2 seeds   (~25 min) START default 14000, MAX 18000
#   L4  5-minute hold at COUNT                     (~7 min)
# One ramp at a time (run-local.sh takes /tmp/claude-1000/ramp.lock). Never build during L1-L4.
set -uo pipefail
LEVEL=$1; LABEL=$2; shift 2
HERE="$(cd "$(dirname "$0")" && pwd)"
ENTRY="$(cd "$HERE/.." && pwd)/.."          # the entry folder; publish-base/ (symlink to the frozen baseline) = FantasyPilotMike, publish-krampus/ = ChristmasKrampus
export PATH=$HOME/.dotnet:$PATH DOTNET_ROOT=$HOME/.dotnet
RUN="$HERE/run-local.sh"
# Frozen baseline build (never rebuilt during a ramp). L3's base arm runs it through the publish-base symlink,
# so build.sh in a worktree (which does rm -rf publish) cannot touch it. Override with BASE_PUBLISH=.
BASE_PUBLISH=${BASE_PUBLISH:-/home/michael-dileo/source/mmo-server-challenge/submissions/fantasy-mmo-pilotMike/publish}
ENTRY="$(cd "$ENTRY" && pwd)"
case $LEVEL in
  L0) (cd "$ENTRY" && ./build.sh && "$HERE/build-krampus.sh" && dotnet test) ;;
  L1) PUBDIR=publish-krampus BINNAME=ChristmasKrampus "$RUN" "$LABEL" "$ENTRY" check "$@" ;;
  L2) S=${START:-8000}; PUBDIR=publish-krampus BINNAME=ChristmasKrampus START=$S MAX=$((S+2000)) "$RUN" "$LABEL" "$ENTRY" ramp "$@" ;;
  L3) [ -x "$BASE_PUBLISH/FantasyPilotMike" ] || { echo "no baseline binary at $BASE_PUBLISH" >&2; exit 2; }
      ln -sfn "$BASE_PUBLISH" "$ENTRY/publish-base"
      for r in 1 2; do
        if [ $r = 1 ]; then SD=111111; BS=222222; else SD=333333; BS=444444; fi
        for arm in krampus base; do
          B=ChristmasKrampus; P=publish-krampus; [ $arm = base ] && { B=FantasyPilotMike; P=publish-base; }
          PUBDIR=$P BINNAME=$B SEED=$SD BOTSEED=$BS START=${START:-14000} MAX=${MAX:-18000} "$RUN" "$LABEL-$arm-r$r" "$ENTRY" ramp "$@"
        done
      done ;;
  L4) PUBDIR=publish-krampus BINNAME=ChristmasKrampus COUNT=${COUNT:?set COUNT} SECS=${SECS:-300} "$RUN" "$LABEL" "$ENTRY" hold "$@" ;;
  *) echo "unknown level $LEVEL" >&2; exit 2 ;;
esac
