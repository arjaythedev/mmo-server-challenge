#!/usr/bin/env bash
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
sub="$(dirname "$here")"
WT="$(cd "$sub/../.." && pwd)"
if ! docker image inspect sml-dev >/dev/null 2>&1; then
  # context is the entry root so the Dockerfile can COPY install.sh
  docker build -t sml-dev -f "$here/Dockerfile" "$sub"
fi
exec docker run --rm --network host -v "$WT:/repo" -v "${SML_TARGET:-sml-target}":/target -v sml-cargo:/home/entrant/.cargo \
  -e CARGO_TARGET_DIR=/target -u entrant -w /repo/submissions/snow-mans-land-unorig-username sml-dev "$@"
