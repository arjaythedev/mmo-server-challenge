export type Pen = CanvasRenderingContext2D;
export const ink = '#100e2a', cream = '#fff6cc', gold = '#ffcc54', mint = '#78eeff', red = '#ff7260';

export function rect(g: Pen, x: number, y: number, w: number, h: number, colour: string) {
  g.fillStyle = colour;
  g.fillRect(Math.round(x), Math.round(y), Math.round(w), Math.round(h));
}

export function disc(g: Pen, x: number, y: number, r: number, colour: string) {
  for (let j = -r; j <= r; j++) {
    const half = Math.floor(Math.sqrt((r + 0.3) ** 2 - j * j));
    rect(g, x - half, y + j, half * 2 + 1, 1, colour);
  }
}

export const colours = ['#ff686e', '#53e6ff'];

export function bolt(g: Pen, x: number, y: number, size: number, colour: string) {
  for (let i = -size; i <= size; i++) {
    const k = i / size;
    rect(g, x - k * size * 0.62 - (k < 0 ? 0.5 : 0.12) * size, y + i,
      size * (0.85 - Math.abs(k) * 0.55), 1, colour);
  }
}

export function drum(g: Pen, x: number, y: number, lane: number, pulse: number) {
  const c = colours[lane];
  const body = lane ? '#1762ac' : '#b22d52';
  for (let i = 13; i >= 0; i--) {
    const w = Math.round(Math.sin(i / 13 * Math.PI) * 3);
    rect(g, x - 30 - w, y + i, 61 + w * 2, 1, ink);
    rect(g, x - 28 - w, y + i, 57 + w * 2, 1, body);
    for (const d of [-1, 1]) rect(g, x + d * (25 + w), y + i, 2, 1, c);
  }
  for (const [offset, radius, colour] of [[13,30,ink],[12,28,body],[8,28,c],[6,28,body],
    [0,31,ink],[0,29,c],[0,26,ink],[0,24,cream],[0,21,body],[0,19,ink]] as const) {
    disc(g, x, y + offset, radius, colour);
  }
  for (let i = 0; i < 12; i++) disc(g, Math.round(x + Math.cos(i * Math.PI / 6) * 28), Math.round(y + Math.sin(i * Math.PI / 6) * 28), 1, ink);
  if (pulse > 0) {
    g.globalAlpha = pulse * 0.45;
    disc(g, x, y, 23, cream);
    g.globalAlpha = 1;
    for (let i = 0; i < 12; i++) {
      const t = i * Math.PI / 6, r = 32 + 25 * (1 - pulse);
      rect(g, x + r * Math.cos(t), y + r * Math.sin(t), 3, 3, gold);
    }
  }
}

export function taiko(w: number, h: number) {
  const bg = document.createElement('canvas');
  bg.width = w; bg.height = h;
  const g = bg.getContext('2d')!;
  const sky = g.createLinearGradient(0, 30, 0, h - 48);
  sky.addColorStop(0, '#261956'); sky.addColorStop(0.52, '#9355b6'); sky.addColorStop(1, '#ff997a');
  g.fillStyle = sky; g.fillRect(0, 0, w, h);
  const moon = Math.round(h * 0.36);
  for (const [r, c] of [[56,'#ac78cd'],[49,'#da9dd5'],[44,'#ffe0ae'],[41,cream]] as const) disc(g,w/2,moon,r,c);
  for (let i = 0; i < 32; i++) {
    const x = (113 * i) % w, y = 44 + (37 * i) % (h - 120);
    const c = y < moon ? '#493280' : '#d97eba';
    for (let k = 0; k < 5; k++) rect(g, x + k * 5, y - k * 2, 58 - k * 12, 2, c);
  }
  for (const d of [-1, 1]) {
    const x = w / 2 + d * (w / 2 - 43);
    const roof = h - 155;
    const steps = [0, -13, -4, -18, -8, 3, -6, 0];
    for (let i = 0; i < roof - 38; i++) {
      const t = i * (steps.length - 1) / (roof - 38), j = Math.floor(t);
      const z = x + d * (steps[j] + (steps[j + 1] - steps[j]) * (t - j));
      rect(g, z - 2, i + 38, 6, 1, '#be9fff');
      rect(g, z, i + 38, 2, 1, cream);
    }
    rect(g,x-1,roof-30,3,33,ink);
    for (let j = 0; j < 3; j++) disc(g,x,roof-9-j*5,2,gold);
    for (let j = 0; j < 4; j++) {
      const y = roof + j * 26, a = 28 + j * 6;
      rect(g,x-a+10,y,2*a-19,32,ink);
      for (let n = -a+14; n < a-12; n += 7) {
        rect(g,x+n,y+11,4,9,'#fe6c55'); rect(g,x+n,y+12,3,5,gold);
      }
      for (let i = -a; i <= a; i++) {
        const k = Math.abs(i / a);
        const line = y + 9 * Math.sin(k * 2.5);
        rect(g,x+i,line,1,5,ink); rect(g,x+i,line,1,1,'#ae78ce');
      }
    }
  }
  for (let i = 0; i < w; i++) {
    const y = h - 75 + Math.sin(i/29)*12 + Math.cos(i/11)*5;
    rect(g,i,y,1,90,'#231945');
    if (i%7===0) for(let j=0;j<4;j++) rect(g,i,y+7+j*7,3,3,(i+j)%3 ? '#fc825e' : '#794a87');
  }
  rect(g,0,h-51,w,21,ink);
  for (let i = 0; i < w; i+=10) rect(g,i,h-51,8,2,'#69508b');
  return bg;
}
