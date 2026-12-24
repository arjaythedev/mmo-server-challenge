#!/usr/bin/env bash
# Publish ChristmasKrampus to ../publish-krampus/ (entry folder). Same flags as the entry's build.sh,
# except the project, the output folder and the binary name (ChristmasKrampus). build.sh itself is the
# scoring script and stays on FantasyPilotMike until the ship decision (PLAN.md §5).
# KRAMPUS_SERVER_GC overrides -p:ServerGarbageCollection (default true, as build.sh; PLAN.md §3.1 wants it measured off).
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
ENTRY="$(cd "$HERE/../.." && pwd)"
export DOTNET_ROOT="${DOTNET_ROOT:-/usr/share/dotnet}"
export PATH="/usr/local/bin:${DOTNET_ROOT}:${PATH}"
export DOTNET_CLI_TELEMETRY_OPTOUT=1
export DOTNET_NOLOGO=1
export DOTNET_SKIP_FIRST_TIME_EXPERIENCE=1

cd "$ENTRY"
rm -rf "$ENTRY/publish-krampus"
dotnet publish ChristmasKrampus/ChristmasKrampus.csproj \
  -c Release \
  -r linux-x64 \
  --self-contained true \
  -p:PublishReadyToRun=true \
  -p:ServerGarbageCollection="${KRAMPUS_SERVER_GC:-true}" \
  -o "$ENTRY/publish-krampus"
