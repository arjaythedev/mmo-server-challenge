import { challengeCards } from './challenges.js';
import { clanOf } from '../content/fourwinds.js';
import type { Context } from '../core/context.js';
import { $, $$, esc } from '../core/dom.js';
import type { ArcadeGame, Standing, DojoGoals } from '../net/index.js';
import type { PadKey } from '../input/types.js';

export const games = [
  ['shuriken', 'Shuriken Master', 'Hidden', '#ffadc9', '00180038007810f81ffc3e7e7c3fff1ffe3c3e780ff808780070006000400000'],
  ['bamboo', 'Bamboo Slash', 'Leaf', '#99ee8a', '0060006000630067006e007c000078603c601e60076000600000006000600060'],
  ['drums', 'Thunder Drums', 'Storm', '#8eeaff', '003e007c00f800f001e003c007fc0ff801f001e003c003800700060004000000'],
  ['koi', 'Koi Rush', 'Tide', '#ffb363', '0000003c007e00fa01fe03fc07f803f003e0018003801f803d8038c000000000'],
  ['leap', 'Ember Leap', 'Ember', '#ff8063', '0100018001c009c00be00ff007f21ff61ff61efc1c7c183c10380c7007e00000'],
] as const;
export function drawBadge(icon: HTMLCanvasElement, item?: typeof games[number]) {
  const g = icon.getContext('2d')!;
  const bits = item?.[4] ?? '00003ffc1ff87ffe5ffa5ffa3ffc0ff007e003c00180018003c007e00ff00000';
  for (let y = 0; y < 16; y++) {
    const row = parseInt(bits.slice(y * 4, y * 4 + 4), 16);
    for (let x = 0; x < 16; x++) if (row & (32768 >> x)) {
      g.fillStyle = x + y < 11 ? '#fff7ca' : item?.[3] ?? '#ffcd53';
      g.fillRect(x, y, 1, 1);
    }
  }
}

let serial = 0;
export const nextRequest = () => ++serial;

function create({ server, game, bus }: Context) {
  const grades = new Map<ArcadeGame, (score: number) => string>();
  const dialog = document.createElement('dialog');
  dialog.id = 'standings';
  dialog.setAttribute('aria-label', 'Dojo leaderboards');
  dialog.innerHTML = `
    <header><canvas width="16" height="16"></canvas><span>Dojo Leaderboards</span><button aria-label="Close dojo board">×</button></header>
    <div class="dojo-games">${games.map(([, title, village, color]) =>
      `<button style="--accent:${color}" aria-label="${title}"><canvas width="16" height="16"></canvas><span>${title}<small>${village} Village</small></span></button>`).join('')}</div>
    <div class="dojo-scores">
      <div class="dojo-title"></div>
      <div class="dojo-period"><button>Daily</button><button>Weekly</button><button>All time</button><button>Challenges</button></div>
      <div class="dojo-row dojo-head"><span>#</span><span>Ninja</span><span>Clan</span><span>Score</span><span>Grade</span></div>
      <div class="dojo-list" aria-live="polite"></div>
      <footer></footer>
    </div>`;
  document.body.append(dialog);
  const tabs = $$<HTMLButtonElement>('.dojo-games button', dialog);
  const times = $$<HTMLButtonElement>('.dojo-period button', dialog);
  const list = $('.dojo-list', dialog), back = $<HTMLButtonElement>('header button', dialog);
  $$<HTMLCanvasElement>('canvas', dialog).forEach((icon, i) => drawBadge(icon, games[i - 1]));

  let index = 0, period = 0, request = 0, timer = 0, next = 0, failed = false;
  let challenges: DojoGoals | undefined;
  let lists: Standing[][] | undefined;
  let leave: () => void;
  const display = () => {
    const [id, title, village, color] = games[index]!;
    dialog.style.setProperty('--accent', color);
    $('.dojo-title', dialog).textContent = title;
    tabs.forEach((b, i) => b.setAttribute('aria-pressed', String(i === index)));
    times.forEach((b, i) => b.setAttribute('aria-pressed', String(i === period)));
    const goals = period === 3;
    $('header span', dialog).textContent = goals ? 'Dojo Challenges' : 'Dojo Leaderboards';
    dialog.setAttribute('aria-label', $('header span', dialog).textContent!);
    $('.dojo-head', dialog).hidden = goals;
    list.scrollTop = 0;
    if (goals && challenges) {
      const featured = games.find(g => g[0] === challenges!.featured)!;
      list.innerHTML = challengeCards(challenges, featured[1], title, id);
      $('footer', dialog).textContent = 'Verified rewards go straight to your pouch';
      return;
    }
    const rows = lists?.[period], mine = rows?.findIndex(row => row.mine) ?? -1;
    const reset = ['Resets at midnight UTC', 'Resets Monday at midnight UTC', 'Best scores ever'][period];
    $('footer', dialog).textContent = goals ? '' : (mine >= 0 ? 'Your rank  #' + (mine + 1) : 'Top 10') + '  ·  ' + reset;
    if (!rows?.length) {
      list.innerHTML = `<p>${failed ? 'Scores unavailable. <button>Retry</button>' : rows ?
        'Set the first score!<br>Play at the ' + village + ' Village dojo.' : 'Loading scores...'}</p>`;
      if (failed) $('button', list).onclick = () => load(index);
      return;
    }
    list.innerHTML = rows.map((row, i) => {
      const clan = clanOf(game, row.clan);
      return `<div class="dojo-row${row.mine ? ' mine' : ''}"><span>${i + 1}</span><span title="${esc(row.name)}">${esc(row.name)}</span>
        <span style="color:${clan.colour}">${esc(clan.name)}</span><span>${row.score.toLocaleString('en-US')}</span>
        <span>${grades.get(id)?.(row.score) ?? ''}</span></div>`;
    }).join('');
  };
  const cancel = () => { window.clearTimeout(timer); request = 0; };
  const fail = () => { cancel(); failed = true; display(); };
  function load(i: number) {
    cancel();
    index = i;
    challenges = undefined;
    lists = undefined;
    failed = false;
    display();
    // Coalesce rapid tab switches within the service's 400 ms read limit.
    timer = window.setTimeout(() => {
      next = performance.now() + 500;
      request = nextRequest();
      server.arcade.board(games[i]![0], request);
      timer = window.setTimeout(fail, 7000);
    }, Math.max(0, next - performance.now()));
  }
  bus.on('net:arcade-error', e => { if (request && request === e.request) fail(); });
  bus.on('net:arcade-board', e => {
    if (!request || request !== e.request) return;
    cancel();
    challenges = e.challenges;
    lists = e.lists;
    display();
  });
  tabs.forEach((b, i) => b.onclick = () => { if (index !== i || failed) load(i); });
  times.forEach((b, i) => b.onclick = () => { period = i; display(); });
  back.onclick = () => leave();
  dialog.oncancel = e => { e.preventDefault(); leave(); };
  return {
    grades, dialog,
    open(id: ArcadeGame | 'goals' | undefined, close: () => void) {
      leave = close;
      period = id === 'goals' ? 3 : 0;
      if (id && id !== 'goals') index = games.findIndex(g => g[0] === id);
      load(index);
      dialog.hidden = false;
      dialog.showModal();
      tabs[index]!.focus();
    },
    hide() { cancel(); dialog.close(); },
    key(e: KeyboardEvent | PadKey) {
      if ('stopImmediatePropagation' in e) e.stopImmediatePropagation();
      const active = document.activeElement;
      if (e.key === 'Escape') { e.preventDefault(); leave(); }
      else if (e.key === 'Tab') {
        e.preventDefault();
        const buttons = $$<HTMLButtonElement>('button', dialog);
        const i = buttons.findIndex(b => b === active);
        const d = 'shiftKey' in e && e.shiftKey ? -1 : 1;
        buttons[(i + d + buttons.length) % buttons.length]?.focus();
      } else if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        if (!('repeat' in e && e.repeat) && active instanceof HTMLButtonElement) active.click();
      } else if (e.key.startsWith('Arrow')) {
        e.preventDefault();
        const vertical = e.key === 'ArrowUp' || e.key === 'ArrowDown';
        const buttons = vertical ? tabs : times, i = vertical ? index : period;
        const d = e.key === 'ArrowDown' || e.key === 'ArrowRight' ? 1 : -1;
        const b = buttons[(i + d + buttons.length) % buttons.length]!;
        b.focus(); b.click();
      }
    },
  };
}

const views = new WeakMap<Context, ReturnType<typeof create>>();
export function standings(ctx: Context) {
  if (!views.has(ctx)) views.set(ctx, create(ctx));
  return views.get(ctx)!;
}
