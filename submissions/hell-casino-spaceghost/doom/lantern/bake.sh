#!/bin/sh
# Offline only. The challenge server and bridge serve the committed payloads.
set -eu
here=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
if [ -z "${GLASSWORKS:-}" ]; then
    export GLASSWORKS="$here/../../build/glassworks"
    mkdir -p "$(dirname -- "$GLASSWORKS")"
    (cd "$here/glassworks" && blood build -o "$GLASSWORKS")
fi
for scene in optics engrave wardrobe armory carve carrier tables promenade reels turntable cardcase revue bandstand waterline footlights ../arena/carve ../arena/quays; do
    python3 -B "$here/$scene.py"
done
