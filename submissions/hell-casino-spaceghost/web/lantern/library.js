// Both WebGPU and WebGL use the same module instance. Some hosts
// disallow blob modules or already compress JavaScript for us.
async function load() {
  let url;
  try {
    const [{inflate}, {default: integrity}] = await Promise.all([
      import("../gzip.js"), import("./renderer-hash.js"),
    ]);
    const file = new URL("./renderer.js.gz", import.meta.url);
    const module = await inflate(file, integrity);
    module.headers.set("Content-Type", "text/javascript");
    url = URL.createObjectURL(await module.blob());
    return await import(url);
  } catch {
    return import("./renderer.js");
  } finally {
    if (url) URL.revokeObjectURL(url);
  }
}

export const {
  GaussianSplatRenderer, SplatMesh, PerspectiveCamera, Scene,
  WebGLRenderer, WebGPURenderer, Mesh, MeshBasicMaterial,
  BufferGeometry, Float32BufferAttribute,
} = await load();
