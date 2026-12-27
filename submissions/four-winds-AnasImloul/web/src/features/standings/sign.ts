// A lacquered notice board with a tiled cap, clan streamers and a brass cup.
export function sign(color: string) {
  const img = document.createElement('canvas');
  img.width = img.height = 44;
  const g = img.getContext('2d')!;
  const ink = '#281c2c', brass = '#eca13f', gold = '#ffdf66', light = '#fff5bf';
  function rect(x: number, y: number, w: number, h: number, c: string) {
    g.fillStyle = c; g.fillRect(x, y, w, h);
  }
  rect(3, 39, 38, 4, '#21153055');
  for (const x of [7, 31]) {
    rect(x, 6, 6, 35, ink); rect(x + 1, 9, 4, 30, '#86402b'); rect(x + 1, 8, 1, 30, '#ce7541');
    rect(x - 1, 36, 8, 5, ink); rect(x, 37, 6, 2, '#877586');
  }
  rect(4, 10, 36, 24, ink); rect(5, 12, 34, 20, '#a8522b'); rect(6, 13, 32, 18, '#512533');
  for (const x of [7, 32]) {
    rect(x, 14, 5, 16, color); rect(x + 2, 28, 1, 2, '#512533');
    rect(x, 15, 5, 1, light); rect(x, 25, 5, 1, light);
  }
  rect(14, 16, 16, 5, brass); rect(15, 17, 14, 3, ink); rect(16, 21, 12, 1, gold);
  rect(17, 15, 10, 7, brass); rect(17, 15, 10, 2, light); rect(18, 17, 6, 6, gold);
  rect(19, 17, 2, 4, light); rect(19, 22, 6, 2, brass); rect(21, 23, 2, 4, gold);
  rect(19, 26, 6, 1, light); rect(17, 27, 10, 2, brass); rect(18, 27, 6, 1, gold);
  for (let i = 0; i < 4; i++) {
    const x = 10 - 3 * i;
    rect(x, 1 + i * 2, 44 - 2 * x, 5, ink);
    rect(x + 1, 2 + i * 2, 42 - 2 * x, 2, '#526085');
    rect(x + 2, 2 + i * 2, 40 - 2 * x, 1, '#929fc3');
  }
  rect(3, 10, 38, 1, brass);
  for (const x of [1, 39]) { rect(x, 5, 4, 5, ink); rect(x + 1, 5, 2, 3, gold); }
  return img;
}
