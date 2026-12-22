// The interface scale: one number, `ui`, that makes the margins, the buttons and the words drawn on the world grow with the window
// (the hud is laid out for about 1280 x 720). The page lays out in its own units and a CSS transform grows the whole of it; the
// canvases are backed by that many more pixels, and the text on the world canvas is drawn that much larger.
//   uiFor(width, height)   the scale of a window: 1 up to about 1800 x 900, then growing, at most 2.5, in steps of 0.05; a phone is 1
//   measure()              read the window, set `--ui` on the page, return the scale
//   uiScale()              the scale last measured
export const PHONE_MAX = 700;
export const uiFor = (w, h) => (w <= PHONE_MAX ? 1 : Math.round(Math.max(1, Math.min(2.5, Math.min(w / 1800, h / 900))) * 20) / 20);

let ui = 1;
export const uiScale = () => ui;
export function measure() {
  ui = uiFor(window.innerWidth, window.innerHeight);
  document.documentElement.style.setProperty('--ui', String(ui));
  return ui;
}
