// The settings pages' building blocks: headings, rows, switches, sliders and ◀ ▶ selectors, and a setting stored from
// the control that shows it.

import { DEFAULTS, type PrefKey, type Prefs, type PrefStore } from '../../settings/prefs.js';

export type BoolPref = { [K in PrefKey]: Prefs[K] extends boolean ? K : never }[PrefKey];
export type NumPref = { [K in PrefKey]: Prefs[K] extends number ? K : never }[PrefKey];

const isPref = (k: string): k is PrefKey => Object.hasOwn(DEFAULTS, k);
const boolPref = (k: string): k is BoolPref => isPref(k) && typeof DEFAULTS[k] === 'boolean';
const numPref = (k: string): k is NumPref => isPref(k) && typeof DEFAULTS[k] === 'number';

export const head = (t: string): string => `<h3 class="sect"><span>${t}</span></h3>`;

export const row = (label: string, note: string, control: string): string => `<label class="opt"><span class="what">${label}${note ? `<small>${note}</small>` : ''}</span><span class="ctl">${control}</span></label>`;

export const toggle = (prefs: PrefStore, k: BoolPref, label: string, note = ''): string => row(label, note, `<input type="checkbox" class="switch" data-pref="${k}" ${prefs.get(k) ? 'checked' : ''}>`);

export const slider = (attr: string, min: number, max: number, step: number, val: number, out: string): string => `<span class="range"><input type="range" ${attr} min="${min}" max="${max}" step="${step}" value="${val}" style="--v:${(((val - min) / (max - min)) * 100).toFixed(1)}%"><output>${out}</output></span>`;

export const range = (prefs: PrefStore, k: NumPref, label: string, min: number, max: number, step: number, fmt: (x: number) => string, note = ''): string => row(label, note, slider(`data-pref="${k}"`, min, max, step, prefs.get(k), fmt(prefs.get(k))));

export const stepper = (attr: string, text: string): string => `<span class="stepper"><button ${attr}="-1" aria-label="Previous">◀</button><output>${text}</output><button ${attr}="1" aria-label="Next">▶</button></span>`;

/** A control with data-pref changed: stores the setting, and shows the new value beside a slider. */
export function setPref(prefs: PrefStore, t: HTMLInputElement, k: string): void {
  const val = t.type === 'checkbox' ? t.checked : +t.value;
  if (typeof val === 'boolean') { if (boolPref(k)) prefs.set(k, val); } else if (numPref(k)) prefs.set(k, val);
  const out = t.parentElement?.querySelector('output');
  if (out) out.textContent = (k === 'volume' || k === 'music') && typeof val === 'number' ? `${Math.round(val * 100)}%` : String(val);
}
