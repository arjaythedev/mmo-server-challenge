// A gallery plate renders the SH4 scene at several points inside each
// pixel. Integrate light before putting the glass over Doom and JFBuild.
// Only the recorder imports this module. The game keeps its normal buffers.
export function photograph(canvas, view, grid) {
  if (!Number.isInteger(grid) || grid < 2 || grid > 4) throw Error("Invalid sample grid");
  const w = canvas.width, h = canvas.height;
  const paper = new OffscreenCanvas(w, h);
  const ctx = paper.getContext("2d", { willReadFrequently: true });
  ctx.globalCompositeOperation = "copy";
  // Even a white, opaque 4x4 footprint fits in an unsigned word.
  // 16 * 65535 * 255 = 267382800. The last channel sums coverage.
  const sum = new Uint32Array(w * h * 4);
  const linear = new Uint16Array(256), display = new Uint8ClampedArray(65536);
  for (let i = 0; i < linear.length; ++i) {
    const s = i / 255;
    linear[i] = Math.round(65535 * (s <= .04045 ? s / 12.92 : ((s + .055) / 1.055) ** 2.4));
  }
  for (let i = 0; i < display.length; ++i) {
    const x = i / 65535;
    display[i] = 255 * (x <= .0031308 ? 12.92*x : 1.055 * x ** (1/2.4) - .055);
  }
  return () => {
    if (canvas.width !== w || canvas.height !== h) throw Error("Plate size changed");
    sum.fill(0);
    let frame;
    view.samples(grid, () => {
      // Consume each swap texture in the same task as the draw.
      ctx.drawImage(canvas, 0, 0);
      frame = ctx.getImageData(0, 0, w, h);
      const p = frame.data;
      for (let i = 0; i < p.length; i += 4) {
        const alpha = p[i+3];
        sum[i] += linear[p[i]] * alpha;
        sum[i+1] += linear[p[i+1]] * alpha;
        sum[i+2] += linear[p[i+2]] * alpha;
        sum[i+3] += alpha;
      }
    });
    const p = frame.data;
    for (let i = 0; i < p.length; i += 4) {
      const alpha = sum[i+3];
      if (!alpha) continue;
      p[i] = display[Math.round(sum[i] / alpha)];
      p[i+1] = display[Math.round(sum[i+1] / alpha)];
      p[i+2] = display[Math.round(sum[i+2] / alpha)];
      p[i+3] = alpha / (grid * grid);
    }
    ctx.putImageData(frame, 0, 0);
    return paper;
  };
}
