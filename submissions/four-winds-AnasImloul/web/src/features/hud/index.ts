// The heads-up display: you (portrait, hearts, purse, rank, what's on you) top left, the minimap and the way to the
// Moon Shrine top right, the action bar with its cooldowns at the bottom, the interaction prompt over it, and the
// touch buttons on a touch screen. It also lays out the page's shell (web/index.html).

import { relativeTo } from '../../core/assets.js';
import { feature } from '../../core/context.js';
import { $ } from '../../core/dom.js';
import { installActions } from './actions/actions.js';
import { CUES } from './cues.js';
import { installHint } from './hint/hint.js';
import { installMinimap } from './minimap/minimap.js';
import { installPad } from './pad/pad.js';
import { installVitals } from './vitals/vitals.js';

const own = relativeTo(import.meta.url);

declare module '../../core/commands.js' {
  interface GameCommands {
    /** The interact key: talk, shop, climb, duel... whatever the prompt over the action bar says. */
    use: () => void;
  }
}

export default feature({
  name: 'hud',
  markup: {
    vitals: own.html('vitals/vitals.html'),
    actions: own.html('actions/actions.html'),
    hint: own.html('hint/hint.html'),
    mapbox: own.html('minimap/mapbox.html'),
    pad: own.html('pad/pad.html'),
  },
  styles: [own.css('shell.css'), own.css('vitals/vitals.css'), own.css('actions/actions.css'), own.css('hint/hint.css'), own.css('minimap/mapbox.css'), own.css('pad/pad.css')],
  cues: CUES,
  install(ctx) {
    const { bus, commands, interactions, prefs } = ctx;
    const scale = () => { if (prefs.px) document.documentElement.style.setProperty('--pxn', String(prefs.px)); };
    bus.on('app:ready', scale);
    bus.on('view:resized', scale);
    prefs.on((k) => { if (k === 'hudSize' || k === 'largeText') scale(); });
    bus.on('player:joined', () => { $('#hud').hidden = false; });
    commands.register('use', () => { interactions.use(performance.now()); });
    installVitals(ctx);
    installActions(ctx);
    installHint(ctx);
    installMinimap(ctx);
    installPad(ctx);
  },
});
