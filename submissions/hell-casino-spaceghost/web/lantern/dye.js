// An opaque multiply would mix the light itself into the uncovered
// fraction of an antialiased edge. Lift the atlas alpha to one before
// shading in sRGB, then use the original coverage once, at the end.
// Browsers without Canvas filters keep their usual multiply pass.
let plateFilter;
function unmask(c) {
  if (!("filter" in c)) return;
  if (!plateFilter) {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.style.cssText = "position:absolute;width:0;height:0;pointer-events:none";
    svg.setAttribute("aria-hidden", "true");
    svg.innerHTML = '<filter id="hc-straight" color-interpolation-filters="sRGB">' +
      '<feComponentTransfer><feFuncA type="linear" slope="0" intercept="1"/></feComponentTransfer></filter>';
    document.body.append(svg);
    plateFilter = "url(#hc-straight)";
  }
  c.filter = plateFilter;
}

export function shade(c, stamp, w, h, levels, top = 0, bottom = 1) {
  c.save();
  c.globalCompositeOperation = "copy";
  if (levels.every(v => v === 64)) {
    stamp();
    c.restore();
    return;
  }
  unmask(c);
  stamp();
  if ("filter" in c) c.filter = "none";
  const high = Math.max(64, ...levels);
  const colour = i => "rgb(" + levels.slice(i,i+3).map(v => Math.round(255*v/high)).join(" ") + ")";
  if (levels.length > 3) {
    // Place the endpoint gains at pixel centres, even on short patches.
    const gradient = c.createLinearGradient(0,.5,0,h-.5);
    gradient.addColorStop(top, colour(0));
    gradient.addColorStop(bottom, colour(3));
    c.fillStyle = gradient;
  } else c.fillStyle = colour(0);
  c.globalCompositeOperation = "multiply";
  c.fillRect(0,0,w,h);
  // Scale all channels after tinting so a bright red cannot clip blue.
  if (high > 64) {
    c.globalCompositeOperation = "lighter";
    c.globalAlpha = Math.min(1, high/64 - 1);
    c.drawImage(c.canvas, 0,0,w,h);
    c.globalAlpha = 1;
  }
  c.globalCompositeOperation = "destination-in";
  stamp();
  c.restore();
}

// Atlas coordinates and light from two heights identify a shaded pose.
// Keep a bounded set of recent poses, with no CPU readback of the artwork.
// The gain unit is 1/64. Bright punctual lights can add a second exposure.
export function dyeCache(limit, top = 0, bottom = 1, pixelBudget = Infinity) {
  const cache = new Map(), sources = new WeakMap();
  let serial = 0, pixels = 0;
  return function dye(sheet, x, y, w, h, levels) {
    if (!sources.has(sheet)) sources.set(sheet, ++serial);
    const key = [sources.get(sheet), x, y, w, h, ...levels].join();
    let cloth = cache.get(key);
    if (cloth) {
      cache.delete(key);
      cache.set(key, cloth);
      return cloth;
    }
    while (cache.size && (cache.size >= limit || pixels + w*h > pixelBudget)) {
      const first = cache.keys().next().value;
      cloth = cache.get(first);
      pixels -= cloth.width * cloth.height;
      cache.delete(first);
    }
    cloth ??= document.createElement("canvas");
    pixels += w*h;
    if (cloth.width !== w) cloth.width = w;
    if (cloth.height !== h) cloth.height = h;
    const c = cloth.getContext("2d");
    const stamp = () => c.drawImage(sheet, x,y,w,h, 0,0,w,h);
    shade(c, stamp, w, h, levels, top, bottom);
    cache.set(key, cloth);
    return cloth;
  };
}
