// The menu's main page: where to go, and a view of your ninja's corner of the island.

import { clanOf, rankName, regionName, regionOf } from '../../content/fourwinds.js';
import type { CommandName } from '../../core/commands.js';
import { esc } from '../../core/dom.js';
import { KEYS, storage } from '../../core/storage.js';
import type { BindAction } from '../../input/bindings.js';
import { icon } from '../../ui/icons.js';
import type { MenuHost } from './host.js';

/** [icon, label, key, what it does], or null for a rule between groups. */
export type Entry = readonly [icon: string, label: string, key: string, run: () => void] | null;

export function entries(m: MenuHost): Entry[] {
  const { commands, bindings } = m.ctx, k = (x: BindAction) => bindings.cap(x);
  const go = (name: string) => () => { if (commands.has(name as CommandName)) (commands.run as (n: string) => void)(name); };
  return [
    ['skill/JobAction/Interact.png', 'Resume', '', () => m.close()],
    null,
    ['items/Treasure/GoldKey.png', 'My Ninja', '', go('myNinja')],
    ['skill/ItemsWeapon/Money.png', 'Pouch and scrolls', k('pouch'), go('pouch')],
    ['skill/ItemsWeapon/Armor.png', 'Wardrobe and pets', k('wardrobe'), go('wardrobe')],
    ['items/Other/Letter2.png', 'Elder quests', k('quests'), go('quests')],
    ['skill/Spell/OrbLight.png', 'Dojo challenges', '', go('dojoGoals')],
    ['skill/Spell/Upgrade.png', 'Dojo leaderboards', '', go('standings')],
    ['items/Other/Stamp.png', 'Clan war', k('war'), go('war')],
    ['items/Other/Moon.png', 'Map', k('map'), go('map')],
    null,
    ['skill/JobAction/Repair.png', 'Settings', '', () => m.turn('settings')],
    ['skill/Spell/BookLight.png', 'Guide', 'F1', () => m.turn('help')],
    ['skill/Spell/Downgrade.png', 'Leave to title', '', () => { storage.set(KEYS.left, '1'); location.reload(); }],
  ];
}

export function drawHome(m: MenuHost): string {
  const { prefs, store, game, world } = m.ctx, me = store.state.player, at = store.state.movement.to, clan = clanOf(game, me.clan);
  const rows = entries(m).map((e, i) => (e ? `<button class="menu-item" data-entry="${i}">${icon(e[0], 16 * prefs.tpx)}<span>${e[1]}</span>${e[2] && !m.touch ? `<kbd>${esc(e[2])}</kbd>` : ''}</button>` : '<hr class="rule">')).join('');
  const place = (world.terrain as { regionName?: (x: number, y: number) => string }).regionName?.(at[0], at[1]) || regionName(regionOf(at[0], at[1]));
  return `<div class="mcard wood menu-card" role="dialog" aria-label="Game menu"><header class="sheet-head"><h2>Four Winds</h2></header>
    <div class="menu-body"><nav class="menu-list inset">${rows}</nav>
    <figure class="vista"><canvas></canvas><figcaption><b>${esc(place)}</b><small class="clan${me.clan & 3} menu-who">${esc(me.name)} · ${esc(clan.name)} ${esc(rankName(game, me.rank))}</small></figcaption></figure></div>
    <p class="menu-note">The island keeps going while you're here. Your ninja is kept as you play.</p>
    <footer class="legend">${m.touch ? '' : '<span><kbd>↑</kbd><kbd>↓</kbd> Choose</span><span><kbd>Enter</kbd> Select</span><span><kbd>Esc</kbd> Resume</span>'}</footer></div>`;
}
