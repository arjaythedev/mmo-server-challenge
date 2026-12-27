// Duels in the Hidden Village's yard: challenge the ninja next to you for a stake (F), answer a challenge (Y / N),
// watch a fight nearby and bet on it, and hear how it ended. The red ring under duellists is drawn by ninjas.

import { relativeTo } from '../../core/assets.js';
import { $ } from '../../core/dom.js';
import { feature } from '../../core/context.js';
import { SPRITE_SCALE as K } from '../../render/sprites.js';
import { UNIT } from '../../world/grid.js';
import { installAsk } from './cards/ask.js';
import { installCrowd } from './cards/crowd.js';
import { installPick } from './cards/pick.js';
import { CUES } from './cues.js';
import { initialDuel, installDuel } from './model.js';

export type { DuelState, Fight } from './model.js';

const own = relativeTo(import.meta.url);

export default feature({
  name: 'duel',
  markup: { duel: own.html('cards/duel.html') },
  styles: [own.css('cards/duel.css')],
  state: () => ({ duel: initialDuel() }),
  cues: CUES,
  install(ctx) {
    installDuel(ctx);
    installPick(ctx);
    installAsk(ctx);
    installCrowd(ctx);

    const warning = $('#duel-return');
    const [x, y] = ctx.game.places.hidden.duel_yard, radius = ctx.game.places.near;
    ctx.render.add('ground', 34, ({ g, me }) => {
      if (!ctx.store.state.duel.mine) return;
      const outside = Math.hypot(me[0] - x * UNIT, me[1] - y * UNIT) > radius * UNIT;
      if (warning.hidden === outside) warning.hidden = !outside;
      g.save();
      g.beginPath();
      g.arc(x * UNIT, y * UNIT, radius * UNIT, 0, Math.PI * 2);
      g.lineWidth = 3;
      g.strokeStyle = '#391a26';
      g.stroke();
      g.lineWidth = 2;
      g.strokeStyle = outside ? '#ff664e' : '#ffda78';
      g.stroke();
      g.restore();
    });
    ctx.bus.on('duel:ended', ({ mine }) => { if (mine) warning.hidden = true; });

    /** Sparks between the two fighters as the duel begins. */
    ctx.bus.on('duel:started', ({ fight }) => {
      const a = ctx.commands.run('ninjas.at', fight.a), b = ctx.commands.run('ninjas.at', fight.b);
      if (!a || !b) return;
      const x = ((a[0] + b[0]) / 2) * UNIT, y = ((a[1] + b[1]) / 2) * UNIT;
      ctx.effects.ring(x, y, 4, 26 * K, 0.7, '#ff4040', 3);
      ctx.effects.flash(x, y - 8 * K, 16 * K, 0.3, '#fff2b0');
      ctx.effects.emit(24, x, y - 8 * K, { colours: ['#ffffff', '#ffd84a', '#ff4040'], speed: 60, lift: 40, gravity: 80, life: 0.7, size: 1, glow: true, twinkle: 10, floor: false });
      ctx.render.jolt(x / UNIT, y / UNIT, 3);
    });
  },
});
