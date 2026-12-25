// The sound board (sfx.html): every sound in audio/sfx.json to play, placed near or far, left or right, with its
// volume, jitter and gap to tune. The tuned file is shown to copy back into the game.

import { Sfx, sfxBank } from '../../audio/sfx.js';
import { $ } from '../../core/dom.js';
import type { Point } from '../../content/data.js';
import { grouped, KEYS } from './board.js';
import { row, type Row } from './row.js';
import { dump } from './tuning.js';

const sfx = new Sfx(() => [0, 0]);
sfx.muted = false;
const bank = await sfxBank.load(), json = structuredClone(bank.json), start = structuredClone(json.sounds);
sfx.use(bank);
sfx.wake();
await sfx.ready;
const meta = sfx.meta!, ctx = sfx.ctx!;

const out = $<HTMLTextAreaElement>('#out'), note = $('#note');
const where = (): Point | undefined => {
  const d = +$<HTMLInputElement>('#dist').value, s = +$<HTMLInputElement>('#side').value;
  return d ? [d * s, d * Math.sqrt(Math.max(0, 1 - s * s))] : undefined;
};
const rows = new Map<string, Row>(), lit = new Map<string, number>();
const show = () => { out.value = dump(json, meta, start); };

function play(name: string): void {
  if (ctx.state !== 'running') { void ctx.resume().then(() => play(name)); return; }
  sfx.last.delete(name);
  sfx.play(name, { at: where() });
  const el = rows.get(name)!.el;
  el.classList.add('playing');
  clearTimeout(lit.get(name));
  lit.set(name, setTimeout(() => el.classList.remove('playing'), Math.max(150, (sfx.buf.get(name)?.duration ?? 0.2) * 1000)));
}

let n = 0;
for (const [title, names] of grouped(Object.keys(meta))) {
  const h = document.createElement('h2');
  h.textContent = title;
  $('#list').append(h);
  for (const name of names.filter((k) => meta[k])) {
    const r = row(name, KEYS[n++] ?? '', meta[name]!, start[name]!, sfx.buf.get(name), { play, tuned: show });
    rows.set(name, r);
    $('#list').append(r.el);
  }
}
show();

for (const id of ['master', 'dist', 'side']) {
  const input = $<HTMLInputElement>(`#${id}`);
  input.addEventListener('input', () => { $(`#${id}-v`).textContent = input.value; if (id === 'master' && sfx.out) sfx.out.gain.value = +input.value; });
}
$('#master').dispatchEvent(new Event('input'));

addEventListener('keydown', (e) => {
  if ((e.target as Element | null)?.closest?.('input, textarea') || e.metaKey || e.ctrlKey || e.repeat) return;
  const hit = [...rows].find(([, r]) => r.key === e.key.toLowerCase());
  if (hit) play(hit[0]);
});
$('#all').addEventListener('click', () => {
  let t = 0;
  for (const name of rows.keys()) { setTimeout(() => play(name), t); t += Math.max(350, (sfx.buf.get(name)?.duration ?? 0.2) * 1000 + 200); }
});
$('#copy').addEventListener('click', async () => {
  await navigator.clipboard.writeText(out.value);
  note.textContent = 'copied';
  setTimeout(() => (note.textContent = ''), 1500);
});
$('#reset').addEventListener('click', () => {
  for (const [name, m] of Object.entries(start)) {
    const now = meta[name]!;
    for (const k of Object.keys(now) as (keyof typeof now)[]) delete now[k];
    Object.assign(now, structuredClone(m));
  }
  for (const r of rows.values()) r.reset();
  show();
});
