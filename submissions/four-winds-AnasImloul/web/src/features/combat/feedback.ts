import type { Context } from '../../core/context.js';
import { $ } from '../../core/dom.js';
import { MODE } from '../../net/index.js';
import { elementOf, isBig } from './model.js';

export function installFeedback({ bus, commands, game, store, ui }: Context): void {
  const me = store.state.player, c = game.combat;
  const root = $('#combat-feedback'), health = $('#health-warning'), hit = $('#hit-receipt');
  const number = $('strong', hit), title = $('b', hit), detail = $('small', hit);
  const base = { jutsu: c.jutsu.damage, second: Math.max(c.second.chain_lightning.damage, c.second.fire_trail.damage_per_sec), shuriken: c.shuriken.damage };
  let previous = '', target = -1, last = 0, damage = 0, hits = 0, timer = 0, koUntil = 0;

  const sync = () => {
    root.hidden = !me.joined || !!ui.panels.current || me.mode === MODE.spirit;
    health.hidden = me.hp <= 0 || me.hp > me.hpMax * 0.25;
    if (!health.hidden) $('b', health).textContent = me.hp + ' HP';
  };
  bus.on('player:profile', sync);
  bus.on('player:vitals', sync);
  bus.on('ui:opened', sync);
  bus.on('ui:closed', sync);
  bus.on('net:closed', () => { root.hidden = true; hit.hidden = true; });

  const show = (badge: string, label: string, line: string, tone: string, ms: number) => {
    number.textContent = badge;
    title.textContent = label;
    detail.textContent = line;
    hit.dataset['tone'] = tone;
    hit.hidden = false;
    clearTimeout(timer);
    timer = window.setTimeout(() => { hit.hidden = true; }, ms);
  };

  bus.on('net:hit', h => {
    if (h.from !== me.id || h.kind === 'heal' || !h.dmg || h.target === me.id) return;
    const now = performance.now();
    if (now < koUntil) return;
    if (target !== h.target || now - last > 240 || h.kind !== 'shuriken' || previous !== 'shuriken') { hits = 0; damage = 0; }
    previous = h.kind;
    target = h.target;
    last = now;
    hits++;
    damage += h.dmg;
    const ninja = store.state.ninjas.all.get(target);
    const element = elementOf(game.clans, h.element);
    const normal = h.kind === 'jutsu' ? base.jutsu : h.kind === 'second'
      ? element === 'fire' ? c.second.fire_trail.damage_per_sec : c.second.chain_lightning.damage : 0;
    const advantage = ninja && normal && h.dmg > normal;
    const resisted = ninja && normal && h.dmg < normal;
    const heavy = isBig(h.kind, h.dmg, base);
    const label = advantage ? 'Advantage ×' + c.jutsu.prey_mult : resisted ? 'Resisted ×' + c.jutsu.hunter_mult
      : heavy ? 'Heavy hit' : hits > 1 ? hits + ' hits' : 'Hit';
    const name = ninja ? commands.run('ninjas.name', target) : target === store.state.raid?.oni ? 'Oni'
      : store.state.mobs.all.has(target) ? 'Yokai' : 'Target';
    show(String(damage), label, (name || 'Ninja') + ' · ' + h.hpPct + '% HP',
      advantage || heavy ? 'gold' : resisted ? 'resisted' : 'hit', 1050);
  });

  bus.on('combat:ko', k => {
    if (!k.mine) return;
    koUntil = performance.now() + 1800;
    const line = k.bounty ? '+' + k.bounty + ' ryo bounty' : 'Knocked out';
    show('KO', k.victimName, line, 'gold', 2100);
  });
}
