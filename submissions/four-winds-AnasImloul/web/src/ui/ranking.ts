import { nextGoal } from './challenges.js';
import { games, nextRequest, standings } from './standings.js';
import type { Context } from '../core/context.js';
import { $ } from '../core/dom.js';
import type { ArcadeGame } from '../net/index.js';
import type { PadKey } from '../input/types.js';

export function ranking(ctx: Context, id: ArcadeGame, start: HTMLButtonElement,
  grade: (score: number) => string, play: (seed: number) => void) {
  const { server, bus } = ctx, view = standings(ctx);
  view.grades.set(id, grade);
  const root = $('#' + id);
  start.insertAdjacentHTML('afterend', `<button class="ranking-top" type="button">Top 10</button>
    <span class="ranking-note" aria-live="polite" hidden></span>`);
  const top = $<HTMLButtonElement>('.ranking-top', root), note = $('.ranking-note', root);
  let request = 0, pending = false, timer = 0;
  const message = (text: string) => {
    note.classList.remove('settled');
    note.hidden = !text;
    note.textContent = text;
  };
  const done = () => {
    window.clearTimeout(timer);
    pending = false;
    start.disabled = top.disabled = false;
    request = 0;
  };
  const failure = (text: string) => {
    done();
    message(text);
  };
  const wait = (text: string) => {
    pending = true;
    start.disabled = top.disabled = true;
    message(text);
    timer = window.setTimeout(() => failure('No server reply. Try again.'), 7000);
    request = nextRequest();
    return request;
  };
  top.onclick = () => view.open(id, () => { view.hide(); top.focus(); });
  bus.on('net:arcade-error', e => {
    if (e.request !== request || !pending) return;
    failure(e.reason === 'too-far' ? 'Return to the dojo.' : 'Run unavailable. Try again.');
  });
  bus.on('net:arcade-start', e => {
    if (e.request !== request || !pending) return;
    done();
    message('');
    top.hidden = true;
    play(e.seed);
  });
  bus.on('net:arcade-board', e => {
    if (e.request !== request || !pending) return;
    done();
    if (e.score !== null) {
      const i = e.lists[0].findIndex(row => row.mine);
      const reward = e.challenges.earned;
      const rank = i >= 0 ? ' · Daily #' + (i + 1) : '';
      message('Verified ' + e.score.toLocaleString('en-US') + rank);
      note.classList.add('settled');
      if (reward) {
        const paid = document.createElement('b');
        paid.textContent = 'Challenge cleared · +' + reward + ' ryo';
        note.append(paid);
      }
      const next = document.createElement('small');
      const featured = games.find(g => g[0] === e.challenges.featured)!;
      next.textContent = nextGoal(e.challenges, featured[1], id);
      note.append(next);
    }
  });
  return {
    reset() {
      done();
      if (view.dialog.open) view.hide();
      message('');
      top.hidden = false;
    },
    begin() {
      if (!pending && !view.dialog.open) server.arcade.start(id, wait('Preparing round...'));
    },
    finish(round: { seed: number; replay: number[] }) {
      top.hidden = false;
      if (round.replay.length > (id === 'drums' ? 512 : 640)) { message('Too many inputs. Local score only.'); return; }
      server.arcade.finish(id, wait('Checking score...'), round.seed, round.replay);
    },
    key(e: KeyboardEvent | PadKey, playing: boolean, close: () => void) {
      if (view.dialog.open) { view.key(e); return true; }
      if ('stopImmediatePropagation' in e) e.stopImmediatePropagation();
      if (e.key === 'Escape') {
        e.preventDefault();
        close();
        return true;
      }
      if (e.key === 'Tab') {
        e.preventDefault();
        const buttons = Array.from(root.querySelectorAll<HTMLButtonElement>('button')).filter(b => !b.disabled && b.offsetWidth);
        const i = buttons.findIndex(b => b === document.activeElement);
        const direction = 'shiftKey' in e && e.shiftKey ? -1 : 1;
        buttons[(i + direction + buttons.length) % buttons.length]?.focus();
        return true;
      }
      if (e.key === 'Enter' || e.key === ' ') {
        if (e.target instanceof Element && e.target.closest('[data-close]')) { e.preventDefault(); close(); return true; }
        if (!playing) {
          e.preventDefault();
          if (!('repeat' in e && e.repeat)) {
            const active = document.activeElement;
            if (active instanceof HTMLButtonElement && root.contains(active)) active.click();
            else start.click();
          }
          return true;
        }
      }
      return !playing;
    },
  };
}
