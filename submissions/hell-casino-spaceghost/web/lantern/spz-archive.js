export async function get(name, signal) {
  const response = await fetch(new URL(name, import.meta.url), { signal });
  if (!response.ok) throw Object.assign(Error("Missing " + name), { status: response.status });
  return response.arrayBuffer();
}

export function lumpBytes(wad, key) {
  const lump = wad.getLumpByName(key);
  if (!lump) throw Error("Missing " + key);
  const view = wad.getLumpData(lump);
  return new Uint8Array(view.buffer, view.byteOffset, view.byteLength).slice();
}

export function checkLighting(meshes) {
  if (meshes.some((mesh) => !mesh.numSplats || mesh.splats.getNumSh() !== 4))
    throw Error("Unlit instrument");
}
