// The page is a shell (web/index.html) with a <template data-slot="name"> wherever a component's markup goes. Each
// component's markup is its own file (web/html/<feature>/<part>.html), declared by its feature and mounted into its slot
// before any feature installs, so the page reads exactly as if it had been written out whole.

import { hideMissingImages } from '../core/assets.js';

/** Puts the markup in place of its slot. False when the slot isn't on the page (yet). */
export function mount(slot: string, markup: string): boolean {
  const t = document.querySelector(`template[data-slot="${slot}"]`);
  if (!t) return false;
  t.replaceWith(document.createRange().createContextualFragment(markup.trimEnd()));
  return true;
}

/**
 * Mounts every slot's markup. A slot may sit inside another component's markup (the hunt's line inside the map's box),
 * so this goes round until nothing more fits; markup whose slot never appears (its container's feature isn't
 * installed) is left out. An image in it whose file is not there is hidden (see hideMissingImages).
 */
export function mountAll(markup: Map<string, string>): string[] {
  hideMissingImages();
  const left = new Map(markup);
  for (let progress = true; progress && left.size;) {
    progress = false;
    for (const [slot, html] of left) if (mount(slot, html)) { left.delete(slot); progress = true; }
  }
  return [...left.keys()];
}
