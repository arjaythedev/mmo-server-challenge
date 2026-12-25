// Settings, Accessibility: calmer motion, larger text and higher contrast.

import type { Tab } from './host.js';
import { head, toggle } from './widgets.js';

export const accessTab: Tab = {
  id: 'access',
  name: 'Accessibility',

  draw({ ctx: { prefs } }) {
    return `${head('Comfort')}
      ${toggle(prefs, 'reducedMotion', 'Reduce motion', 'Calms camera shake, pulses and panel animations. Also follows your system setting.')}
      ${toggle(prefs, 'largeText', 'Larger text')}
      ${toggle(prefs, 'contrast', 'High contrast', 'Solid panels and brighter outlines.')}
      <p class="note">Nothing in the interface is told by colour alone: finished steps carry a filled mark, locked skills a lock, and cooldowns count down in seconds.</p>`;
  },
};
