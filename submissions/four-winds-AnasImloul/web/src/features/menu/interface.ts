// Settings, Interface: the size of the heads-up display, what it shows, and the words over heads on the isle.

import type { Tab } from './host.js';
import { head, row, stepper, toggle } from './widgets.js';

const SIZES = [0, 2, 3, 4];

export const interfaceTab: Tab = {
  id: 'interface',
  name: 'Interface',

  draw({ ctx: { prefs } }) {
    const size = prefs.get('hudSize');
    return `${head('Heads-up display')}
      ${row('Interface size', 'Hearts, map and action bar, in whole pixels so they stay sharp. Auto picks one for your window.', stepper('data-hud-step', size ? `${size}×` : `Auto (${Math.round(prefs.px * 10) / 10}×)`))}
      ${toggle(prefs, 'tracker', 'Quest tracker', 'Your elder quests on screen as you play.')}
      ${toggle(prefs, 'barFade', 'Quiet action bar', 'Fades the action bar while you explore.')}
      ${toggle(prefs, 'tooltips', 'Tooltips', 'Details when you point at skills and items.')}
      ${head('On the isle')}
      ${toggle(prefs, 'damage', 'Damage numbers')}
      ${toggle(prefs, 'names', "Other players' names")}
      ${toggle(prefs, 'ownName', 'Your own name')}
      ${toggle(prefs, 'petNames', 'Your companion\'s name')}`;
  },

  click(d, m) {
    if (!d['hudStep']) return false;
    const { prefs } = m.ctx, i = SIZES.indexOf(prefs.get('hudSize'));
    prefs.set('hudSize', SIZES[(Math.max(0, i) + Number(d['hudStep']) + SIZES.length) % SIZES.length]!);
    m.refresh();
    return true;
  },
};
