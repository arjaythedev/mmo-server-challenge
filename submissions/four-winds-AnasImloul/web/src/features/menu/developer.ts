// Settings, Developer: the server's developer switches, listed only while it runs with FOURWINDS_DEV=1.

import type { Tab } from './host.js';
import { head, row, toggle } from './widgets.js';

export const developerTab: Tab = {
  id: 'dev',
  name: 'Developer',

  shown: (ctx) => !!ctx.commands.run('dev.state')?.ready,

  draw({ ctx: { commands, prefs } }) {
    const on = commands.run('dev.state')?.on ?? 0, bit = (b: number, label: string, note: string) => row(label, note, `<input type="checkbox" class="switch" data-dev="${b}" ${on & b ? 'checked' : ''}>`);
    return `${head('Developer mode')}<p class="note">The server runs with <b>FOURWINDS_DEV=1</b>, so these work for every player on it. Switch it off before anyone else plays.</p>
      ${bit(1, 'God mode', 'No blow lands on you and you are never knocked out.')}
      ${bit(2, 'Deep pockets', 'Your ryo never runs low.')}
      ${toggle(prefs, 'devTeleport', 'Teleport from the map', 'Click a spot on the map to go there.')}
      ${head('Unlock')}
      <div class="row"><button class="btn go" data-dev-all>Unlock everything</button><button class="btn" data-dev-fill>Ryo and scrolls</button><button class="btn" data-dev-raid>Wake a raid</button><button class="btn" data-dev-bell>Ring the bell</button></div>
      <p class="note">Unlock everything teaches every scroll, gives every outfit your clan may wear and every pet, and fills your tools and food.</p>`;
  },

  click(d, { ctx: { commands } }) {
    if (d['devAll'] !== undefined) commands.run('dev.all');
    else if (d['devFill'] !== undefined) commands.run('dev.fill');
    else if (d['devRaid'] !== undefined) commands.run('dev.raid');
    else if (d['devBell'] !== undefined) commands.run('dev.bell');
    else return false;
    return true;
  },

  change(t, e, { ctx: { commands } }) {
    if (t.dataset['dev'] === undefined || e.type !== 'change') return;
    const b = Number(t.dataset['dev']), on = commands.run('dev.state')?.on ?? 0;
    commands.run('dev.set', t.checked ? on | b : on & ~b);
  },
};
