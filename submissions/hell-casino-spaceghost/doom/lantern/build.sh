#!/bin/sh
# Rebuild the browser renderer and all of the Lantern Glass clouds.
set -eu
here=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
web="$here/../../web/lantern"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
npm install --prefix "$tmp" --no-audit --no-fund --no-save --package-lock=false \
  gaussian-splat-lite@1.11.1 three@0.187.0 esbuild@0.25.12
# The released loader resolves absolute model URLs against window even in a worker.
sed -i 's/window\.location\.href/globalThis.location.href/g' \
  "$tmp/node_modules/gaussian-splat-lite/dist/gaussian-splat-lite.module.js"
cat > "$tmp/renderer.mjs" <<'JS'
export { WebGLRenderer, Scene, PerspectiveCamera,
  Mesh, BufferGeometry, Float32BufferAttribute, MeshBasicMaterial } from "three";
export { WebGPURenderer } from "three/webgpu";
export { GaussianSplatRenderer, SplatMesh } from "gaussian-splat-lite";
JS
mkdir -p "$web"
"$tmp/node_modules/.bin/esbuild" "$tmp/renderer.mjs" --bundle --format=esm --minify \
  --supported:template-literal=false --legal-comments=inline --outfile="$web/renderer.js"
python3 "$here/../pack_web.py"
cp "$tmp/node_modules/three/LICENSE" "$web/three-LICENSE.txt"
cp "$tmp/node_modules/gaussian-splat-lite/LICENSE" "$web/splat-LICENSE.txt"
cp "$tmp/node_modules/gaussian-splat-lite/NOTICE" "$web/splat-NOTICE.txt"
echo 'Hell Casino adapts the model URL base to globalThis.location for use in a dedicated worker.' >> "$web/splat-NOTICE.txt"
cp "$tmp/node_modules/gaussian-splat-lite/THIRD_PARTY_LICENSES.md" "$web/splat-third-party.md"
"$here/bake.sh"
