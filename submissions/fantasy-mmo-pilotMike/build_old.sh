#!/usr/bin/env bash
# Previous scoring script (FantasyPilotMike), kept for comparison runs. Publishes to publish-old/.
# Submission contract: build the server from source. Runs as a normal user from
# inside this entry folder, with a 10-minute limit and network for NuGet.
# Publishes self-contained linux-x64 on the scoring box so ReadyToRun crossgens
# for that CPU. Does not build tests, benches, or tools; web/ is already committed.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
export DOTNET_ROOT="${DOTNET_ROOT:-/usr/share/dotnet}"
export PATH="/usr/local/bin:${DOTNET_ROOT}:${PATH}"
export DOTNET_CLI_TELEMETRY_OPTOUT=1
export DOTNET_NOLOGO=1
export DOTNET_SKIP_FIRST_TIME_EXPERIENCE=1

cd "$HERE"
rm -rf "$HERE/publish-old"
dotnet publish FantasyPilotMike/FantasyPilotMike.csproj \
  -c Release \
  -r linux-x64 \
  --self-contained true \
  -p:PublishReadyToRun=true \
  -p:ServerGarbageCollection=true \
  -o "$HERE/publish-old"
