// What the action bar holds: your fighting moves (with your clan's jutsu icons), the four tools and the four foods,
// each with its key, its gamepad button, its cooldown and what it does in words.

import { clanOf, hunterOf, preyOf, type Game } from '../../../content/fourwinds.js';
import { esc } from '../../../core/dom.js';
import type { Frozen } from '../../../core/store.js';
import type { BindAction } from '../../../input/bindings.js';
import type { CooldownKey, PlayerState } from '../../player/index.js';

export interface SlotDef {
  action: BindAction;
  group: 'fight' | 'tools' | 'food';
  icon: string;
  /** A skill icon (24 px, with a Disabled twin) rather than an item (16 px). */
  skill: boolean;
  cd: CooldownKey | null;
  count: ((me: Frozen<PlayerState>) => number) | null;
  locked: ((me: Frozen<PlayerState>) => boolean) | null;
  tip: string;
}

/** The skill icons by element: the clan jutsu, then the second jutsu. */
const ELEMENT: Record<string, [string, string]> = {
  fire: ['Fireball', 'BookFire'], water: ['WaterCanon', 'Heal'], leaf: ['BookPlant', 'OrbPlant'], thunder: ['BookThunder', 'OrbLight'],
};

/** A gamepad button for the actions that have one (input/gamepad.ts). */
export const PAD: Partial<Record<BindAction, string>> = {
  throw: 'ButtonA/Idle', smoke: 'ButtonB/Idle', jutsu: 'ButtonLB', second: 'ButtonRB', tool0: 'ButtonLT', eat0: 'ButtonRT', use: 'ButtonX/Idle', fortune: 'ButtonY/Idle',
};

const SECOND_BIT = 4;
const s = (ticks: number) => `${+(ticks / 20).toFixed(1)}s`;
const tip = (title: string, ...lines: string[]) => `<h4>${title}</h4>${lines.map((l) => `<p>${l}</p>`).join('')}`;

function secondText(g: Game, element: string): string {
  const c = g.combat.second;
  switch (element) {
    case 'fire': return `A line of fire ${c.fire_trail.length} long: ${c.fire_trail.damage_per_sec} a second to foes in it for ${s(c.fire_trail.ticks)}.`;
    case 'water': return `Rain that heals your clan ${c.healing_rain.heal_per_sec} a second for ${s(c.healing_rain.ticks)}.`;
    case 'leaf': return `A grove that stops foes in it throwing or casting for ${s(c.rooting_grove.ticks)}.`;
    default: return `Lightning for ${c.chain_lightning.damage} that jumps to ${c.chain_lightning.jumps} more foes nearby.`;
  }
}

export function slotsFor(g: Game, clanId: number): SlotDef[] {
  const c = g.combat, clan = clanOf(g, clanId), [jutsuIcon, secondIcon] = ELEMENT[clan.element] ?? ELEMENT['fire']!;
  const prey = preyOf(g, clanId), hunter = hunterOf(g, clanId), scroll = g.scrolls.find((x) => x.id === 2);
  const fight: SlotDef[] = [
    { action: 'throw', group: 'fight', icon: 'skill/ItemsWeapon/Shuriken.png', skill: true, cd: 'throw', count: null, locked: null,
      tip: tip('Shuriken', `${c.shuriken.per_volley} stars, ${c.shuriken.damage} each, at the pointer.`, 'A click throws too.') },
    { action: 'jutsu', group: 'fight', icon: `skill/Spell/${jutsuIcon}.png`, skill: true, cd: 'jutsu', count: null, locked: null,
      tip: tip(esc(clan.jutsu), `${c.jutsu.damage} to all in a blast where you aim.`, `<span class="good">×${c.jutsu.prey_mult} on ${esc(prey.name)}</span>, <span class="bad">×${c.jutsu.hunter_mult} on ${esc(hunter.name)}</span>. Neutral in duels.`) },
    { action: 'second', group: 'fight', icon: `skill/Spell/${secondIcon}.png`, skill: true, cd: 'second', count: null, locked: (me) => !(me.learnt & SECOND_BIT),
      tip: tip(esc(clan.second), secondText(g, clan.element), `Learnt at a village shop for ${scroll?.cost ?? 8} scrolls.`) },
    { action: 'smoke', group: 'fight', icon: 'skill/Spell/Mist.png', skill: true, cd: 'smoke', count: null, locked: null,
      tip: tip('Smoke bomb', `Hidden from other clans for ${s(c.smoke.hidden_ticks)}.`, 'Your next throw or cast shows you.') },
  ];
  const tools: SlotDef[] = c.tools.map((t, i) => ({
    action: `tool${i}` as BindAction, group: 'tools', icon: `items/${t.icon.replace(/^Items\//, '')}.png`, skill: false, cd: 'tool', count: (me) => me.tools[i] ?? 0, locked: null,
    tip: tip(esc(t.name), t.damage_per_sec ? `${t.damage_per_sec} a second to foes who step in.` : `${t.damage ?? 0} damage${t.radius ? ` in a ${t.radius} blast` : ''}.`, `${t.price} ryo at the shop.`),
  }));
  const food: SlotDef[] = g.food.map((f, i) => ({
    action: `eat${i}` as BindAction, group: 'food', icon: `items/${f.icon.replace(/^Items\//, '')}.png`, skill: false, cd: null, count: (me) => me.food[i] ?? 0, locked: null,
    tip: tip(esc(f.name), [f.heal ? `Heals ${f.heal}.` : '', f.haste_ticks ? `Cooldowns run faster for ${s(f.haste_ticks)}.` : '', f.regen_ticks ? `Heals ${f.regen_per_sec} a second for ${s(f.regen_ticks)}.` : '', f.ryo_max ? `A slip with up to ${f.ryo_max} ryo inside.` : ''].filter(Boolean).join(' '), `${f.price} ryo · ${s(c.food_cooldown)} between foods. No food in duels.`),
  }));
  return [...fight, ...tools, ...food];
}
