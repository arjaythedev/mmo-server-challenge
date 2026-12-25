// One sound's row on the board: its key, name and reach, its waveform and length, a slider or box for each tuned
// number, and a button that plays it five times to hear the pitch jitter.

import { esc } from '../../core/dom.js';
import type { SfxSound } from '../../audio/sfx.js';
import { KNOBS, valueOf, type Tuned } from './tuning.js';
import { wave } from './wave.js';

export interface RowHooks {
  play(name: string): void;
  /** A tuned number changed. */
  tuned(): void;
}

export interface Row { el: HTMLElement; key: string; reset(): void }

function field(name: string, m: SfxSound, start: SfxSound, key: Tuned, hooks: RowHooks): { el: HTMLLabelElement; reset(): void } {
  const knob = KNOBS[key], l = document.createElement('label'), i = document.createElement('input'), o = document.createElement('output');
  Object.assign(i, { type: knob.type, min: String(knob.min), max: String(knob.max), step: String(knob.step) });
  const show = () => { i.value = String(valueOf(m, key)); o.textContent = i.value; };
  const mark = () => l.classList.toggle('changed', valueOf(m, key) !== valueOf(start, key));
  show();
  l.append(key, i);
  if (knob.type === 'range') l.append(o);
  i.addEventListener('input', () => { m[key] = +i.value; o.textContent = i.value; mark(); hooks.tuned(); });
  i.addEventListener('change', () => hooks.play(name));
  i.addEventListener('click', (e) => e.stopPropagation());
  return { el: l, reset: () => { show(); mark(); } };
}

export function row(name: string, key: string, m: SfxSound, start: SfxSound, b: AudioBuffer | undefined, hooks: RowHooks): Row {
  const el = document.createElement('div'), c = document.createElement('canvas'), x5 = document.createElement('button');
  el.className = 'row';
  el.dataset['key'] = key;
  c.width = 120;
  c.height = 28;
  if (b) wave(c, b);
  x5.textContent = '×5';
  x5.addEventListener('click', (e) => {
    e.stopPropagation();
    for (let i = 0; i < 5; i++) setTimeout(() => hooks.play(name), i * Math.max(260, (b?.duration ?? 0.2) * 700));
  });
  const far = m.reach ? ` <span class="far" title="half as loud at ${m.hear ?? 320}, silent at ${m.reach} units">${m.reach}</span>` : '';
  el.innerHTML = `<span class="key">${key}</span><span class="name">${esc(name)}${far}</span>`;
  el.append(c, Object.assign(document.createElement('span'), { className: 'len', textContent: b ? `${b.duration.toFixed(2)}s` : '?' }));
  const fields = (['vol', 'jitter', 'gap'] as const).map((k) => field(name, m, start, k, hooks));
  el.append(...fields.map((f) => f.el), x5);
  el.addEventListener('click', () => hooks.play(name));
  return { el, key, reset: () => fields.forEach((f) => f.reset()) };
}
