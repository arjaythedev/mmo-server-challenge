#!/usr/bin/env bash
# Checks the committed browser game library (Phaser, MIT) at web/lib/phaser.min.js
# against the pinned SHA-256, and fetches that exact version only if the file is
# missing or doesn't match. Upgrading: change VERSION and SHA256 (check the new
# file's hash from two sources) and commit the new file.
set -euo pipefail
VERSION=3.90.0
SHA256=e92ddef111ba42e92d316979c732311757093688ea1810591cb7aa2858eba7a7
HERE="$(cd "$(dirname "$0")/.." && pwd)"
OUT="$HERE/web/lib/phaser.min.js"

sum() { if command -v sha256sum >/dev/null; then sha256sum "$1"; else shasum -a 256 "$1"; fi | cut -d' ' -f1; }

if [ -f "$OUT" ] && [ "$(sum "$OUT")" = "$SHA256" ]; then
  exit 0
fi
mkdir -p "$(dirname "$OUT")"
for url in "https://cdn.jsdelivr.net/npm/phaser@$VERSION/dist/phaser.min.js" \
           "https://unpkg.com/phaser@$VERSION/dist/phaser.min.js"; do
  if curl -fsSL --retry 2 -o "$OUT.tmp" "$url" && [ "$(sum "$OUT.tmp")" = "$SHA256" ]; then
    mv "$OUT.tmp" "$OUT"
    echo "fetch-phaser: Phaser $VERSION ready"
    exit 0
  fi
  echo "fetch-phaser: $url failed or didn't match the pinned checksum" >&2
done
rm -f "$OUT.tmp"
echo "fetch-phaser: could not get Phaser $VERSION" >&2
exit 1
