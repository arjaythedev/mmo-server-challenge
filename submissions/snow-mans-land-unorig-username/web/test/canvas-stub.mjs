// A Canvas2D context that draws nothing: it records fillText calls, every globalAlpha set, and (unless ops is false, as
// in the bench) each fill ('fill <style>') and stroke ('stroke <style> <lineWidth>') in ops and each fillText's
// [x, y, font, fillStyle] in at, for render tests and the bench. pixel: drawText (font.js) calls record their text in
// texts and [x, y, scale, color, outline] in at, through the context's textHook, as the HUD tests read pixel text.
export function stubContext(ops = true, pixel = false) {
  const props = {}, rec = { texts: [], at: [], alphas: [], ops: [] };
  const fns = {
    createRadialGradient: () => ({ addColorStop() {} }), createLinearGradient: () => ({ addColorStop() {} }), measureText: (t) => ({ width: 7 * t.length }), fillText: (t) => rec.texts.push(t),
  };
  if (ops) Object.assign(fns, { fill: () => rec.ops.push(`fill ${props.fillStyle}`), stroke: () => rec.ops.push(`stroke ${props.strokeStyle} ${props.lineWidth}`),
    fillText: (t, x, y) => { rec.texts.push(t); rec.at.push([x, y, props.font, props.fillStyle]); } });
  if (pixel) fns.textHook = (t, x, y, scale, color, outline) => { rec.texts.push(t); rec.at.push([x, y, scale, color, outline]); };
  const g = new Proxy(props, {
    get: (o, k) => (k === 'rec' ? rec : k in fns ? fns[k] : k in o ? o[k] : () => {}),
    set: (o, k, v) => { if (k === 'globalAlpha') rec.alphas.push(v); o[k] = v; return true; },
  });
  g.globalAlpha = 1; rec.alphas.length = 0;
  return g;
}
