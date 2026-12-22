// What the interface adds to the world's drawing primitives (art/ink.js): its own pigments, a plate colour and the paper's grain.
// The knife-cut shapes (poly, line, wedge, hatch, ngon) and the seeded noise are the world's, re-exported here under short names.
import { N } from '../art/ink.js';

export const { rng, poly, ngon, line, wedge, hatch, speckTile, grain } = N;

export const PAPER = '#eadfc2';
export const INK = '#16110d';
export const RED = '#b3281b';
export const OCHRE = '#d09a33';
export const VERD = '#5f8f77';
export const WOAD = '#5b7f94';
export const TONE = '#1d1a14'; // the dark plate colour of the margins

// Bone paper with a few darker and lighter fibres.
export function paperTile(size, seed) {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const x = c.getContext('2d'), r = rng(seed);
  x.fillStyle = PAPER; x.fillRect(0, 0, size, size);
  for (let i = 0; i < size * size / 260; i++) {
    const px = r() * size, py = r() * size, l = 1 + r() * 4, a = r() * Math.PI;
    x.fillStyle = r() < 0.6 ? 'rgba(120,92,48,0.10)' : 'rgba(255,248,224,0.22)';
    x.save(); x.translate(px, py); x.rotate(a); x.fillRect(0, 0, l, 1); x.restore();
  }
  for (let i = 0; i < size * size / 1500; i++) { x.fillStyle = 'rgba(70,48,24,0.16)'; x.fillRect(r() * size, r() * size, 1, 1); }
  return c;
}
