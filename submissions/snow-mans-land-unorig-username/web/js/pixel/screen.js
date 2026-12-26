// The world is drawn into a low-resolution buffer (art pixels) and scaled up to the window by a whole number S, so
// every art pixel is an exact S x S block of device pixels: chunky and crisp, never blurred.

// device px per art pixel: about 270 art pixels tall at any window height
export const pixelScale = (h) => Math.max(2, Math.round(h / 270));

export class PixelScreen {
  // makeCanvas: () => a canvas (document.createElement('canvas') in the browser, a stand-in in tests)
  constructor(makeCanvas) {
    this.buf = makeCanvas().getContext('2d');
    this.w = this.h = 0;
    this.W = this.H = this.S = 0;
  }

  // the window in device px; resizes the buffer when it changes (a resize or a DPR change)
  size(w, h) {
    const changed = w !== this.w || h !== this.h;
    if (changed) {
      this.w = w; this.h = h;
      this.S = pixelScale(h); this.H = Math.round(h / this.S); this.W = Math.ceil(w / this.S);
      this.buf.canvas.width = this.W; this.buf.canvas.height = this.H; // resetting the size clears the buffer and its state
    }
    return { W: this.W, H: this.H, S: this.S, changed };
  }

  // the buffer onto the window's context g at exactly W*S x H*S from the corner (it may overhang the edge by under S)
  present(g, w, h) {
    this.size(w, h);
    g.imageSmoothingEnabled = false;
    g.drawImage(this.buf.canvas, 0, 0, this.W * this.S, this.H * this.S);
    if (this.H * this.S < h) g.clearRect(0, this.H * this.S, w, h - this.H * this.S); // H rounds down: no stale HUD in the last rows
  }
}
