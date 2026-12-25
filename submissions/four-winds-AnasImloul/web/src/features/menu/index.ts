// The game menu (Esc), its settings and the guide. Nothing pauses while it's open: the island is shared.

import { relativeTo } from '../../core/assets.js';
import { feature } from '../../core/context.js';
import { CUES } from './cues.js';
import { installDev } from './dev.js';
import { GameMenu } from './menu.js';

const own = relativeTo(import.meta.url);

export default feature({
  name: 'menu',
  styles: [own.css('menu.css')],
  cues: CUES,
  install(ctx) {
    const { commands, bus } = ctx, menu = new GameMenu(ctx);
    installDev(ctx);
    commands.register('menu', () => menu.show());
    commands.register('menu.toggle', () => (menu.open ? menu.close() : menu.show()));
    commands.register('help', () => menu.show('help'));
    bus.on('dev:changed', () => { if (menu.open && menu.view === 'settings') menu.refresh(); });
  },
});
