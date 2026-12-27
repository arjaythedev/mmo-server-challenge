// Your clan's elder: F by the elder (or J anywhere, to read) opens the pack's dialogue box with the elder's portrait
// and words typed out, then the day's three tasks with their progress and rewards. Accepting and handing in need the
// elder; dropping works anywhere.

import { clanOf, questText, rankName } from '../../../content/fourwinds.js';
import type { Context } from '../../../core/context.js';
import { $, esc } from '../../../core/dom.js';
import { mmss } from '../../../core/time.js';
import { ORDER } from '../../../core/interactions.js';
import type { QuestRecord } from '../../../net/index.js';
import { faceArt } from '../../../render/sprites.js';
import { icon, ICONS } from '../../../ui/icons.js';
import { elderNear } from '../model.js';

declare module '../../../ui/panels.js' {
  interface GamePanels { quests: void }
}

declare module '../../../core/commands.js' {
  interface GameCommands {
    /** Opens or closes the elder's tasks. */
    quests: () => void;
  }
}

declare module '../../../core/events.js' {
  interface GameEvents {
    /** An elder starts talking. */
    'quests:greet': { clan: number };
  }
}

/** Each clan's elder: portrait and name. */
export const ELDERS = [
  { face: 'OldMan', name: 'Elder Enji' }, { face: 'OldWoman', name: 'Elder Mizuki' },
  { face: 'OldMan2', name: 'Elder Moku' }, { face: 'OldMan3', name: 'Elder Raiko' },
] as const;

const STATE: Record<QuestRecord['state'], string> = { offered: 'Offered', active: 'Under way', done: 'Done!', 'handed-in': 'Rewarded' };

export function installElder(ctx: Context): void {
  const { bus, server, store, game, ui, commands, interactions } = ctx, me = store.state.player, qs = store.state.quests;
  const dialog = $('#quests-dialog'), face = $<HTMLImageElement>('#quests-face'), say = $('#quests-say'), who = $('#quests-who');
  const list = $('#quests-list'), note = $('#quests-note'), title = $('#quests-title');
  let typing = 0, full = '', atElder = false, dropArmed = -1;

  const updateNote = () => {
    const time = qs.resetAt ? 'Reset in ' + mmss(Math.max(0, qs.resetAt - performance.now())) : 'Hourly reset';
    note.textContent = (atElder ? 'New tasks every hour' : 'Visit ' + ELDERS[me.clan & 3]!.name + ' to accept or claim') + ' · ' + time;
  };
  let timer = 0;
  const type = (text: string, clan: number) => {
    clearInterval(typing);
    full = text;
    let n = 0;
    say.textContent = '';
    dialog.classList.add('talking');
    bus.emit('quests:greet', { clan });
    typing = window.setInterval(() => {
      n += 1;
      say.textContent = full.slice(0, n);
      if (n >= full.length) { clearInterval(typing); dialog.classList.remove('talking'); }
    }, 24);
  };
  dialog.addEventListener('click', () => { clearInterval(typing); say.textContent = full; dialog.classList.remove('talking'); });

  const greeting = (): string => {
    const mine = clanOf(game, me.clan), list_ = qs.list, rank = rankName(game, me.rank);
    if (!atElder) return `${ELDERS[me.clan & 3]!.name} waits in ${mine.name} Village. Accept tasks and claim rewards there; you can drop one anywhere.`;
    if (!qs.known || !list_.length) return `The winds are quiet today, ${rank}. Come back soon.`;
    if (list_.some((q) => q.state === 'done')) return `Well done, ${rank}! Hand it over and take what you earned.`;
    if (list_.every((q) => q.state === 'handed-in')) return 'All tasks complete. Rest, and pull a fortune or two.';
    if (list_.some((q) => q.state === 'offered')) return `Three tasks for the ${mine.name} this hour, ${rank}. Choose well: ${clanOf(game, mine.beats).name} will not wait.`;
    return 'Go on, the task will not finish itself.';
  };

  const gift = (q: QuestRecord) => {
    const k = game.quests.kinds[q.kind];
    if (!k) return '';
    return [k.ryo ? `${icon(ICONS.ryo, 10)} ${k.ryo}` : '', k.scrolls ? `${icon(ICONS.scroll, 10)} ${k.scrolls}` : '', k.merit ? `${icon(ICONS.merit, 10)} ${k.merit} merit` : ''].filter(Boolean).join(' ');
  };

  $('#quests-pin').onclick = () => commands.run('map.track', 'elder');
  const fill = () => {
    $('#quests-pin').hidden = atElder;
    if (!qs.list.length) { list.innerHTML = ''; note.textContent = qs.known ? 'No tasks today.' : 'The elder has not spoken yet.'; return; }
    list.innerHTML = qs.list.map((q, i) => {
      const k = game.quests.kinds[q.kind], pct = Math.min(100, (q.progress / Math.max(1, q.target)) * 100);
      let act = '';
      if (q.state === 'offered') act = `<button type="button" class="wbtn" data-q="accept" data-i="${i}"${atElder ? '' : ' disabled title="Only by your elder"'}>Accept</button>`;
      if (q.state === 'active') act = `<button type="button" class="wbtn" data-q="drop" data-i="${i}">${dropArmed === i ? 'Sure?' : 'Drop'}</button>`;
      if (q.state === 'done') act = `<button type="button" class="wbtn go" data-q="hand" data-i="${i}"${atElder ? '' : ' disabled title="Only by your elder"'}>Hand in</button>`;
      if (q.state === 'active') {
        const raid = store.state.raid.state;
        const goal = q.kind === 0 || q.kind === 8 ? 'shrine' : q.kind === 6 ? 'marsh' : q.kind === 7 ? 'yard'
          : q.kind === 5 && (raid === 'coming' || raid === 'marching') ? 'raid' : '';
        if (goal) act = `<button class="wbtn" data-q="pin" data-place="${goal}">Track</button>` + act;
      }
      return `<li class="quests-item ${q.state}">
        <span class="quests-text">${esc(questText(k, q.target))}</span>
        <span class="quests-act">${act}</span>
        <span class="quests-bar"><i style="width: ${q.state === 'offered' ? 0 : q.state === 'active' ? pct : 100}%"></i></span>
        <span class="quests-gift"><span class="quests-state">${STATE[q.state]}${q.state === 'active' ? ` ${q.progress}/${q.target}` : ''}</span>${gift(q)}</span>
      </li>`;
    }).join('');
    updateNote();
  };

  ui.panels.register({
    id: 'quests',
    open: () => {
      clearInterval(timer);
      timer = window.setInterval(updateNote, 1000);
      atElder = elderNear(ctx, performance.now()) === me.clan;
      const e = ELDERS[me.clan & 3]!;
      face.src = faceArt(e.face);
      who.textContent = e.name;
      title.textContent = atElder ? `${clanOf(game, me.clan).name} Elder` : 'Quests';
      dropArmed = -1;
      type(greeting(), me.clan);
      fill();
    },
    close: () => { clearInterval(timer); clearInterval(typing); },
  });
  commands.register('quests', () => ui.panels.toggle('quests'));

  list.addEventListener('click', (e) => {
    const b = (e.target as Element).closest<HTMLButtonElement>('[data-q]');
    if (!b || b.disabled) return;
    const i = Number(b.dataset['i']), op = b.dataset['q'];
    if (op === 'pin') commands.run('map.track', b.dataset['place']!);
    else if (op === 'accept') server.quest.accept(i);
    else if (op === 'hand') server.quest.handIn(i);
    else if (op === 'drop') {
      if (dropArmed !== i) { dropArmed = i; fill(); return; }
      dropArmed = -1;
      server.quest.drop(i);
    }
  });

  server.onReject('quest', (r) => {
    if (r === 'too-far') ui.notify.toast(`Talk to ${ELDERS[me.clan & 3]!.name} in ${clanOf(game, me.clan).name} Village to do that.`, 'bad');
    else if (r === 'full') ui.notify.toast('You carry enough tasks. Finish or drop one first.', 'bad');
    else if (r === 'not-now') ui.notify.toast('Not yet: finish the task first.', 'bad');
    else return false;
    return true;
  });

  bus.on('raid:changed', () => { if (ui.panels.isOpen('quests')) fill(); });
  bus.on('quests:changed', ({ handed, done }) => {
    if (!ui.panels.isOpen('quests')) return;
    fill();
    if (handed.length) type(`Splendid! The ${clanOf(game, me.clan).name} are proud of you.`, me.clan);
    else if (done.length && atElder) type(greeting(), me.clan);
  });

  const pending = () => qs.list.some((q) => q.state === 'done' || q.state === 'offered');
  interactions.add({
    order: ORDER.elder,
    prompt: (now) => {
      if (!me.joined) return null;
      const c = elderNear(ctx, now);
      if (c < 0) return null;
      if (c !== me.clan) return { html: `The ${esc(clanOf(game, c).name)} elder. Yours waits in ${esc(clanOf(game, me.clan).name)} Village.`, advice: true };
      return { html: `${ui.ctl('F', 'Use')} Talk to ${ELDERS[c & 3]!.name}${pending() ? ' <b class="quests-bang">!</b>' : ''}` };
    },
    use: (now) => {
      if (!me.joined || elderNear(ctx, now) !== me.clan) return false;
      ui.panels.open('quests');
      return true;
    },
  });
}
