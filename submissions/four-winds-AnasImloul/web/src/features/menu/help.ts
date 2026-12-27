// The guide (F1): the goal in three lines, the controls as bound now, and the clans' circle.

import type { Game } from '../../content/fourwinds.js';
import { esc } from '../../core/dom.js';
import type { BindAction, Bindings } from '../../input/bindings.js';

export const TOUCH_HELP = [
  ['Left thumb', 'Drag to walk'], ['Red button', 'Throw shuriken; hold to keep throwing'], ['Round buttons', 'Jutsu, second jutsu, smoke, use'],
  ['Tap the world', 'Throw there'], ['Bar', 'Tap a tool to use it, a food to eat it'], ['Top buttons', 'Menu, chat, emotes, rally, fortune, pouch'], ['Pinch', 'Zoom'],
];

export function drawHelp(bindings: Bindings, touch: boolean, game: Game): string {
  const k = (...a: BindAction[]) => a.map((x) => `<kbd>${esc(bindings.cap(x))}</kbd>`).join('');
  const walk = (['up', 'left', 'down', 'right'] as const).map((a) => bindings.cap(a)).join('');
  const keys = [
    [`<kbd>${esc(walk)}</kbd>`, 'Walk. Water and lava too, once you learn Water Step and Ember Step'],
    [k('throw'), 'Throw shuriken at the pointer (or click)'],
    [k('jutsu'), 'Your clan jutsu where you point (or right-click)'],
    [k('second'), 'Your second jutsu, once learnt at a village dojo'],
    [k('smoke'), 'Smoke bomb: hidden from other clans for a while'],
    [k('tool0', 'tool1', 'tool2', 'tool3'), 'Bomb, caltrops, kunai, dynamite'],
    [k('eat0', 'eat1', 'eat2', 'eat3'), 'Eat onigiri, noodles, a fortune cookie, honey'],
    [k('use'), 'Talk to an elder, shop, learn arts at a dojo, climb a shrine roof, challenge a duel'],
    [k('fortune'), 'Pull a fortune: an omikuji slip with ryo inside'],
    [`${k('emotes')} ${k('rally')}`, 'Emote wheel; rally your clan to where you point'],
    [`${k('pouch')} ${k('wardrobe')} ${k('quests')}`, 'Pouch and scrolls, wardrobe, elder quests'],
    [`${k('war')} ${k('map')} ${k('chat')}`, 'Clan war board, map, chat'],
    ['<kbd>Esc</kbd>', 'Close a panel, or open this menu'],
  ];
  const rows = (touch ? TOUCH_HELP : keys).map(([a, b]) => `<dt>${a}</dt><dd>${b}</dd>`).join('');
  const circle = game.clans.map((c) => `<li><b class="clan${c.id & 3}">${esc(c.name)}</b> beats <b class="clan${c.beats & 3}">${esc(game.clans[c.beats]?.name ?? '')}</b>: its jutsu deals ×${game.combat.jutsu.prey_mult} damage.</li>`).join('');
  return `<div class="mcard wood guide" role="dialog" aria-label="Guide"><header class="sheet-head"><h2>Guide</h2><button class="x" data-back title="Back (Esc)" aria-label="Back"></button></header>
    <section class="guide-goal inset"><ol>
      <li>Every minute the <b>Moon Shrine</b> rises somewhere on the island. Follow the gold arrow.</li>
      <li>Stand in its ring: the meter tips toward the clan with the most ninjas there. Knock the others out to tip it back.</li>
      <li>At the bell the leading clan takes it: its banner flies over the region, and each of its ninjas in the ring gets a scroll and ryo.</li>
    </ol></section>
    <div class="guide-body"><section class="inset"><h3 class="sect"><span>Controls</span></h3><dl class="keys">${rows}</dl></section>
    <section class="inset"><h3 class="sect"><span>The four winds</span></h3><ul class="tips">${circle}
      <li><b>Duels.</b> Both fighters start at full HP. Food and clan advantages are disabled. Return to the yard within ${game.duel.grace_ticks / 20} seconds or forfeit.</li>
      <li><b>Bounties.</b> A KO streak puts a price on your head. Whoever stops you takes it.</li>
      <li><b>Oni raids.</b> Now and then an oni marches on a village. Its clan defends it; anyone can strike it for a share of its chest.</li>
      <li><b>Dojo challenges.</b> Earn ryo for verified grades. Open Dojo challenges to see today's featured game and weekly progress. Rewards go straight to your pouch.</li>
      <li><b>Leaderboards.</b> Use the trophy board beside a dojo or open Dojo leaderboards from the menu. Compare daily, weekly and all-time scores.</li>
      <li><b>Ember Leap.</b> At the Ember Village dojo, tap or press Space to leap over lava. Jump again in the air for high rings.</li>
      <li><b>Koi Rush.</b> At the Tide Village dojo, swim upstream for pearls. Tap a lane or use the arrow keys to dodge rocks.</li>
      <li><b>Thunder Drums.</b> At the Storm Village dojo, tap each drum as the lightning reaches it. Use F and J or the arrow keys.</li>
      <li><b>Bamboo Slash.</b> Visit the dojo south of the Leaf Village shrine. Swipe through bamboo, free spirits and dodge bombs.</li>
      <li><b>The Hidden Village.</b> Shop, teahouse, duels and the dojo for Shuriken Master and clan changes.</li>
    </ul></section></div></div>`;
}
