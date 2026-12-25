// The prompt over the action bar: what the interact key does where you stand (core/interactions.ts), asked each frame.
// Advice shows quietly; on a touch screen the line itself is the Use button.

import type { Context } from '../../../core/context.js';
import { $, replay } from '../../../core/dom.js';

export function installHint({ interactions, render, store, commands }: Context): void {
  const box = $('#hint'), text = $('#hint-text');
  let shown = '', quiet = false;
  box.addEventListener('click', () => { if (!quiet) commands.run('use'); });
  render.onFrame(70, (now) => {
    const p = store.state.player.joined ? interactions.prompt(now) : { html: '' };
    const advice = !!p.advice;
    if (p.html === shown && advice === quiet) return;
    shown = p.html;
    quiet = advice;
    text.innerHTML = p.html;
    box.hidden = !p.html;
    box.classList.toggle('advice', advice);
    if (p.html) replay(box, 'in');
  });
}
