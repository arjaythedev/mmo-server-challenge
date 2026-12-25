// Fighting: the keys that throw and cast (aimed at the pointer, the nearest foe or the way you face), the mark under
// the mouse, every throw, blast, zone and hit animated, KOs and bounties told, and the spirit you drift as after a KO.

import { relativeTo } from '../../core/assets.js';
import { feature } from '../../core/context.js';
import { aimer } from './aim.js';
import { installCommands } from './commands.js';
import { CUES } from './cues.js';
import { installFeedback } from './feedback.js';
import { Flights } from './fx/projectiles.js';
import { Stage, type Kit } from './fx/stage.js';
import { installHits } from './hits.js';
import { installKo } from './ko.js';
import { installReticle } from './reticle.js';
import { installSpirit } from './spirit/spirit.js';
import { Chains, installThrown } from './thrown.js';

export type { CombatAction } from './model.js';

const own = relativeTo(import.meta.url);

export default feature({
  name: 'combat',
  markup: { 'combat-feedback': own.html('feedback.html'), spirit: own.html('spirit/spirit.html') },
  styles: [own.css('feedback.css'), own.css('spirit/spirit.css')],
  cues: CUES,
  install(ctx) {
    const { render, effects, game } = ctx;
    const stage = new Stage(render), flights = new Flights(), chains = new Chains();
    const colours = new Map(game.clans.map((c) => [c.element, c.colour]));
    const kit: Kit = { stage, fx: effects, jolt: (x, y, amp) => render.jolt(x, y, amp), colour: (e) => colours.get(e) ?? '#f4ecd8' };
    const aim = aimer(ctx);
    installCommands(ctx, aim, stage);
    installReticle(ctx, aim);
    installThrown(ctx, kit, flights, chains);
    installHits(ctx, kit, flights, chains);
    installKo(ctx, kit);
    installFeedback(ctx);
    installSpirit(ctx, kit, aim);
  },
});
