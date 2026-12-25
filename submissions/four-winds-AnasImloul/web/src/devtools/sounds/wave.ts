/** Draws a sound's waveform across the canvas: one column of its loudest swing per pixel. */
export function wave(c: HTMLCanvasElement, b: AudioBuffer): void {
  const g = c.getContext('2d')!, d = b.getChannelData(0), w = c.width, h = c.height, per = Math.ceil(d.length / w);
  g.fillStyle = '#e8c070';
  for (let x = 0; x < w; x++) {
    let lo = 0, hi = 0;
    for (let i = x * per; i < Math.min(d.length, (x + 1) * per); i++) { lo = Math.min(lo, d[i]!); hi = Math.max(hi, d[i]!); }
    const y0 = Math.round((1 - hi) * h / 2), y1 = Math.round((1 - lo) * h / 2);
    g.fillRect(x, y0, 1, Math.max(1, y1 - y0));
  }
}
