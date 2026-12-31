// The regular array already holds the anisotropic mip chain. The two
// finer grids only need their top level. Preserve the previous grid
// independently for each finish until its successor is ready.
export function closeups(gl, bitmap, names, software) {
  const target = gl.TEXTURE_2D_ARRAY;
  const limit = software ? 0 : gl.getParameter(gl.MAX_TEXTURE_SIZE);
  const all = (1 << names.length) - 1;
  function tier(side, unit, suffix, sheets) {
    const layers = sheets.map(name => names.indexOf(name));
    const mask = layers.reduce((bits, i) => bits | (1 << i), 0);
    return { side, unit, suffix, layers, mask, loaded:0, failed:0, shown:0, unavailable:side > limit };
  }
  const fine = tier(2048, 14, "-2x", names);
  const inlay = tier(4096, 15, "-4x", ["HCRUNNER", "MAHOGANY", "ROSEWOOD"]);
  let active = false, visible = 0, large = false;

  function allocate(level) {
    const texture = gl.createTexture();
    gl.bindTexture(target, texture);
    gl.texStorage3D(target, 1, gl.RGBA8, level.side, level.side, level.layers.length);
    gl.texParameteri(target, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(target, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    if (!texture || gl.getError() !== gl.NO_ERROR) {
      level.unavailable = true;
      gl.deleteTexture(texture);
      throw Error("No room for the fine finishes");
    }
    level.texture = texture;
  }

  // A single transfer bounds decode memory. Choose the next sheet from
  // the *current* room, even after changing rooms during a download.
  async function upload(level, layer) {
    const bit = 1 << layer, { side, unit, suffix, layers } = level;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 20000);
    let image;
    active = true;
    try {
      image = await bitmap(names[layer] + suffix, controller.signal);
      if (image.width !== side || image.height !== side) throw Error("Wrong finish dimensions");
      gl.activeTexture(gl.TEXTURE0 + unit);
      if (!level.texture) allocate(level);
      gl.texSubImage3D(target,0,0,0,layers.indexOf(layer),side,side,1,gl.RGBA,gl.UNSIGNED_BYTE,image);
      if (gl.getError() !== gl.NO_ERROR) throw Error("Cannot upload " + names[layer]);
      level.loaded |= bit;
    } catch (e) {
      level.failed |= bit;
      console.warn("Keeping the previous finish", e.message);
    } finally {
      clearTimeout(timer);
      image?.close();
      active = false;
      next();
    }
  }
  function requested(level) {
    if (level.unavailable) return 0;
    if (level === fine) return visible;
    return large ? visible & fine.loaded & level.mask : 0;
  }
  function remaining(level) {
    return requested(level) & ~(level.loaded | level.failed);
  }
  function next() {
    if (active) return;
    const level = remaining(fine) ? fine : inlay;
    const bits = remaining(level);
    if (bits) upload(level, 31 - Math.clz32(bits & -bits));
  }
  function changed(level) {
    return level.shown !== (requested(level) & level.loaded);
  }
  return {
    prepare(layers, width) {
      visible = width >= 2048 && !navigator.connection?.saveData ? layers & all : 0;
      large = width >= 3200;
      next();
      fine.shown = visible & fine.loaded;
      inlay.shown = requested(inlay) & inlay.loaded;
      return fine.shown;
    },
    bind(closeup, detail, slots) {
      gl.uniform1i(closeup, fine.shown ? fine.unit : 3);
      gl.uniform1i(detail, inlay.shown ? inlay.unit : 3);
      const plane = i => inlay.shown & (1 << i) ? i : -1;
      const [a,b,c] = inlay.layers;
      gl.uniform3i(slots, plane(a), plane(b), plane(c));
    },
    changed: () => changed(fine) || changed(inlay),
    ready: () => !remaining(fine) && !remaining(inlay),
    revisit() { visible = fine.failed = inlay.failed = 0; },
  };
}
