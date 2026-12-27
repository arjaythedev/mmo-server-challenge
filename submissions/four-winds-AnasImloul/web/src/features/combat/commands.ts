// The fighting keys: throw, clan jutsu, second jutsu, smoke and the four tools, each aimed (aim.ts) and checked
// against what we know first (a spirit can't fight, cooldowns, an empty pouch, a jutsu not learnt), with a press just
// before a cooldown ends held and sent the moment it does. Refusals the server still sends are explained here too.

import { clanOf } from '../../content/fourwinds.js';
import type { Context } from '../../core/context.js';
import { esc } from '../../core/dom.js';
import { MODE, type RejectOutcome, type RejectReason } from '../../net/index.js';
import type { Aimer } from './aim.js';
import type { Stage } from './fx/stage.js';
import { BUFFER_MS, remaining, SECOND_BIT, SLACK_MS, type CombatAction } from './model.js';

const SAY_MS = 1800;

export function installCommands(ctx: Context, aim: Aimer, stage: Stage): void {
  const { commands, server, store, game, ui, floaters, bus } = ctx, me = store.state.player, c = game.combat;
  const said = new Map<string, number>(), held = new Set<CombatAction>();

  /** A toast, at most once in a while for the same words. */
  const say = (key: string, html: string, kind: '' | 'bad' = '') => {
    const now = performance.now();
    if (now - (said.get(key) ?? 0) < SAY_MS) return;
    said.set(key, now);
    ui.notify.toast(html, kind);
  };

  /** A small word over your head: what isn't ready yet. */
  const murmur = (what: CombatAction, text: string) => {
    const now = performance.now(), at = aim.origin(now);
    bus.emit('combat:refused', { what });
    if (!at || now - (said.get(`m-${what}`) ?? 0) < 500) return;
    said.set(`m-${what}`, now);
    floaters.add({ x: at[0], y: at[1], text, colour: '#b8c4d8', t0: now, size: 13, lift: 44 });
  };

  /** Whether `what` may go now; a press just short of the end of its cooldown runs `again` when it ends. */
  const may = (what: CombatAction, again: () => void, quiet = false): boolean => {
    if (!me.joined) return false;
    if (me.mode === MODE.spirit) { say('spirit', 'A spirit can\'t fight. You take form again soon.'); return false; }
    const left = remaining(me.cooldowns[what], performance.now());
    if (left <= SLACK_MS) return true;
    if (left <= BUFFER_MS) {
      if (!held.has(what)) { held.add(what); stage.later(left - SLACK_MS / 2, () => { held.delete(what); again(); }); }
      return false;
    }
    if (!quiet) murmur(what, `${(left / 1000).toFixed(1)}s`);
    return false;
  };

  const fire = (): void => {
    if (!may('throw', fire, true)) return;
    const a = aim.solve(c.shuriken.range, performance.now());
    if (a) server.throw(a.aim);
  };

  const jutsu = (): void => {
    if (!may('jutsu', jutsu)) return;
    const a = aim.solve(c.jutsu.reach, performance.now());
    if (a) server.jutsu(false, a.aim, a.dist);
  };

  const second = (): void => {
    if (!me.joined) return;
    const clan = clanOf(game, me.clan);
    if (!(me.learnt & SECOND_BIT)) {
      const cost = game.scrolls[2]?.cost ?? 8;
      say('learn', `<b>${esc(clan.second)}</b> isn't learnt yet. Any village shop teaches it for ${cost} scrolls.`);
      bus.emit('combat:refused', { what: 'second' });
      return;
    }
    if (!may('second', second)) return;
    const s = c.second, now = performance.now();
    const a = clan.element === 'fire' ? aim.solve(s.fire_trail.length, now, { idle: s.fire_trail.length })
      : clan.element === 'water' ? aim.solve(c.jutsu.reach, now, { foes: false, idle: 0 })
      : clan.element === 'thunder' ? aim.solve(s.chain_lightning.reach, now)
      : aim.solve(c.jutsu.reach, now);
    if (a) server.jutsu(true, a.aim, a.dist);
  };

  const smoke = (): void => { if (may('smoke', smoke)) server.smoke(); };

  const tool = (i: number) => {
    const go = (): void => {
      if (!me.joined) return;
      const t = c.tools[i];
      if (!t) return;
      if ((me.tools[i] ?? 0) <= 0) {
        say(`tool${i}`, `No ${esc(t.name.toLowerCase())} in your pouch. The village shop sells them.`);
        bus.emit('combat:refused', { what: 'tool' });
        return;
      }
      if (!may('tool', go)) return;
      const a = aim.solve(t.reach ?? t.range ?? 100, performance.now(), { idle: t.reach ?? t.range });
      if (a) server.tool(i, a.aim, a.dist);
    };
    return go;
  };

  commands.register('throw', fire);
  commands.register('jutsu', jutsu);
  commands.register('second', second);
  commands.register('smoke', smoke);
  commands.register('tool0', tool(0));
  commands.register('tool1', tool(1));
  commands.register('tool2', tool(2));
  commands.register('tool3', tool(3));

  const refused = (reason: RejectReason): RejectOutcome => {
    switch (reason) {
      case 'cooldown': return 'quiet';
      case 'rooted': say('rooted', 'Rooted! Vines hold your hands still.', 'bad'); return true;
      case 'spirit': say('spirit', 'A spirit can\'t fight. You take form again soon.'); return true;
      case 'need-item': say('need-item', 'Your pouch is out of that. The village shop sells more.'); return true;
      case 'need-scrolls': say('learn', `Your second jutsu isn't learnt yet. Any village shop teaches it for ${game.scrolls[2]?.cost ?? 8} scrolls.`); return true;
      default: return false;
    }
  };
  server.onReject('throw', refused);
  server.onReject('jutsu', refused);
  server.onReject('smoke', refused);
  server.onReject('tool', refused);
}
