// The clan war: who holds each of the island's 16 regions (a banner map under the minimap, and flags flying at each
// region's heart), and the season's board with every clan's shrines, KOs and Kage, opened with K.

import { png, relativeTo } from '../../core/assets.js';
import { feature } from '../../core/context.js';
import { ninjaArt } from '../../render/sprites.js';
import { installBoard } from './board.js';
import { CUES } from './cues.js';
import { installFlags } from './flags.js';
import { installStrip } from './strip.js';

const own = relativeTo(import.meta.url);
const flag = (colour: string) => png(ninjaArt(`flags/flag-${colour}.png`));

export default feature({
  name: 'war',
  assets: {
    red: flag('red'), blue: flag('blue'), green: flag('green'), yellow: flag('yellow'), white: flag('white'),
  },
  markup: { 'war-strip': own.html('strip/strip.html'), war: own.html('board/board.html') },
  styles: [own.css('strip/strip.css'), own.css('board/board.css')],
  cues: CUES,
  install(ctx, art) {
    installStrip(ctx);
    installFlags(ctx, { clans: [art.red, art.blue, art.green, art.yellow], none: art.white });
    installBoard(ctx);
  },
});
