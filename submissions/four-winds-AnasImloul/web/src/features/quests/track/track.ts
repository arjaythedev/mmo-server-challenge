// The tracker at the side of the HUD: the tasks under way with their progress, a flash when one moves on, a call to
// hand in what's done, and a cheer when the elder pays out. Clicking it opens the elder's list.

import { clanOf, questText } from '../../../content/fourwinds.js';
import type { Context } from '../../../core/context.js';
import { $, $$, esc, replay } from '../../../core/dom.js';
import { ELDERS } from '../elder/elder.js';

export function installTrack({ bus, store, game, ui, commands }: Context): void {
  const me = store.state.player, qs = store.state.quests;
  const box = $('#quest-track'), list = $('#quest-track-list');

  const fill = () => {
    const shown = qs.list.map((q, i) => ({ q, i })).filter(({ q }) => q.state === 'active' || q.state === 'done');
    const offered = qs.list.filter((q) => q.state === 'offered').length;
    box.hidden = !me.joined || (!shown.length && !offered);
    list.innerHTML = shown.map(({ q, i }) => {
      const k = game.quests.kinds[q.kind], pct = Math.min(100, (q.progress / Math.max(1, q.target)) * 100);
      return q.state === 'done'
        ? `<li class="qt-item done" data-i="${i}">${esc(questText(k, q.target))}<br><span class="qt-call">Done! Hand in to ${ELDERS[me.clan & 3]!.name}</span></li>`
        : `<li class="qt-item" data-i="${i}">${esc(questText(k, q.target))} <b>${q.progress}/${q.target}</b><div class="qt-bar"><i style="width: ${pct}%"></i></div></li>`;
    }).join('') + (offered && shown.length < 3 ? `<li class="qt-item qt-offer">${offered} task${offered === 1 ? '' : 's'} waiting at the elder in ${esc(clanOf(game, me.clan).name)} Village</li>` : '');
  };

  $('#quest-track-head').addEventListener('click', () => commands.run('quests'));
  list.addEventListener('click', () => commands.run('quests'));

  bus.on('quests:changed', ({ first, moved, done, handed }) => {
    const before = qs.list;
    fill();
    if (first) return;
    for (const i of moved) { const el = $$<HTMLElement>(`[data-i="${i}"]`, list)[0]; if (el) replay(el, 'bump'); }
    for (const i of done) {
      const k = game.quests.kinds[before[i]?.kind ?? -1];
      ui.notify.toast(`Task done: <b>${esc(questText(k, before[i]?.target ?? 0))}</b>. Hand it in to your elder.`, 'gold');
    }
    for (const i of handed) {
      const k = game.quests.kinds[before[i]?.kind ?? -1];
      ui.notify.banner('Task complete', k ? `+${k.ryo} ryo${k.scrolls ? `, +${k.scrolls} scroll${k.scrolls === 1 ? '' : 's'}` : ''}, +${k.merit} merit` : 'The elder is pleased');
      const li = document.createElement('li');
      li.className = 'qt-item cheer';
      li.textContent = k ? `${questText(k, before[i]?.target ?? 0)}: rewarded!` : 'Rewarded!';
      list.prepend(li);
      box.hidden = false;
      setTimeout(() => { li.remove(); fill(); }, 1500);
    }
  });
  bus.on('player:joined', fill);
  bus.on('clan:changed', fill);
}
