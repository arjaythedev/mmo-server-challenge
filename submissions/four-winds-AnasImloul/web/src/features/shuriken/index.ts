import { ranking } from '../../ui/ranking.js';
import { relativeTo } from '../../core/assets.js';
import { feature } from '../../core/context.js';
import { $ } from '../../core/dom.js';
import { MODE } from '../../net/index.js';
import { uiSheetPath, sheet } from '../../render/sprites.js';
import { rank, Round, ROUND, wave } from './model.js';
import { paint } from './paint.js';
import { scenery } from './scenery.js';

declare module '../../ui/panels.js' {
  interface GamePanels { shuriken: void }
}
declare module '../../core/events.js' {
  interface GameEvents {
    'range:cue': { sound: string; rate?: number; delay?: number };
  }
}

const own = relativeTo(import.meta.url);

export default feature({
  name: 'shuriken',
  markup: { shuriken: own.html('range.html'), 'range-launch': own.html('launch.html') },
  styles: [own.css('range.css')],
  cues: { 'range:cue': cue => ({ ...cue, vol: 0.65 }) },
  install(ctx) {
    const { bus, commands, game, input, prefs, render, store, ui } = ctx;
    const canvas = $<HTMLCanvasElement>('#shuriken canvas'), g = canvas.getContext('2d')!;
    const start = $<HTMLButtonElement>('.range-start'), status = $('.range-status');
    const stageEl = $('.range-stage');
    const launch = document.querySelector<HTMLButtonElement>('#range-launch');
    const portrait = matchMedia('(max-aspect-ratio: 6/5)');
    const cue = (sound: string, rate = 1, delay = 0) => bus.emit('range:cue', { sound, rate, delay });
    let stage: 'ready' | 'play' | 'result' = 'ready', round = new Round(), zero = 0, last = 0;
    let bg: HTMLCanvasElement, best = 0, record = false, aim: [number, number] | null = null;
    const resize = () => {
      round.impacts = [];
      canvas.width = portrait.matches ? 300 : 480;
      canvas.height = portrait.matches ? 400 : 270;
      bg = scenery(canvas.width, canvas.height);
      aim = null;
    };
    portrait.addEventListener('change', () => { if (ui.panels.isOpen('shuriken')) resize(); });
    const close = () => { if (ui.panels.isOpen('shuriken')) ui.panels.close(); };
    const ranks = ranking(ctx, 'shuriken', start, rank, seed => {
      if (stage === 'play') return;
      round = new Round(seed);
      zero = performance.now() + 1800;
      last = -1801;
      stage = 'play';
      stageEl.classList.add('is-playing');
      start.hidden = true;
      status.textContent = 'Get ready';
    });
    const finish = () => {
      stage = 'result';
      ranks.finish(round);
      stageEl.classList.remove('is-playing');
      record = round.score > best;
      if (record) {
        best = round.score;
      }
      cue('gong');
      if (record) cue('bonus', 1, 0.25);
      start.textContent = 'Play again';
      start.hidden = false;
      status.textContent = 'Score ' + round.score + '. Personal best ' + best;
    };
    const fire = (x: number, y: number) => {
      if (stage !== 'play') return;
      const hit = round.throwAt(x, y, Math.floor(performance.now() - zero), canvas.width, canvas.height);
      if (!hit) return;
      cue('throw');
      if (hit.points <= 0) cue('cancel', hit.ally ? 0.65 : 1, 0.08);
      else {
        cue('impact', 1.1, 0.08);
        if (hit.bull || round.combo % 4 === 0) cue('coin', 1 + Math.min(round.combo, 16) / 32, 0.1);
      }
    };
    const point = (e: PointerEvent): [number, number] => {
      const r = canvas.getBoundingClientRect();
      return [(e.clientX - r.left) * canvas.width / r.width, (e.clientY - r.top) * canvas.height / r.height];
    };
    canvas.addEventListener('pointermove', e => { if (e.pointerType === 'mouse') aim = point(e); });
    canvas.addEventListener('pointerdown', e => {
      e.preventDefault();
      if (e.button !== 0 || !e.isPrimary) return;
      const at = point(e);
      aim = e.pointerType === 'mouse' ? at : null;
      fire(...at);
    });
    canvas.addEventListener('pointerleave', () => { aim = null; });
    canvas.addEventListener('contextmenu', e => e.preventDefault());
    start.addEventListener('click', ranks.begin);
    launch?.addEventListener('click', () => {
      const me = store.state.player, at = commands.run('ninjas.at', me.id), [x, y] = game.places.hidden.dojo;
      if (!at || Math.hypot(at[0] - x, at[1] - y) > game.places.near) {
        ui.notify.toast('Stand by the sensei to play Shuriken Master.', 'bad');
        return;
      }
      if (me.mode === MODE.spirit || me.mode === MODE.duel) {
        ui.notify.toast('Come back when you can train.', 'bad');
        return;
      }
      ui.panels.open('shuriken');
    });
    ui.panels.register({
      id: 'shuriken',
      open() {
        resize();
        sheet('char/NinjaBlue.png');
        sheet(uiSheetPath('items/Projectile/Shuriken.png'));
        best = ctx.commands.run('ninja.best', 'shuriken') ?? 0;
        stage = 'ready';
        start.textContent = 'Start round';
        start.hidden = false;
        start.focus();
        status.textContent = 'Aim with the mouse or arrow keys. Click, tap or press Space. Avoid blue allies.';
        input.grab(e => {
          if (ranks.key(e, stage === 'play', close)) return;
          if (e.key.startsWith('Arrow') && stage === 'play') {
            e.preventDefault();
            aim ??= [canvas.width / 2, canvas.height / 2];
            const step = 'pad' in e ? 12 : 5;
            const x = aim[0] + (e.key === 'ArrowRight' ? step : e.key === 'ArrowLeft' ? -step : 0);
            const y = aim[1] + (e.key === 'ArrowDown' ? step : e.key === 'ArrowUp' ? -step : 0);
            aim = [Math.max(0, Math.min(canvas.width, x)), Math.max(0, Math.min(canvas.height, y))];
          }
          if (e.key !== 'Enter' && e.key !== ' ') return;
          e.preventDefault();
          if ('repeat' in e && e.repeat) return;
          fire(...(aim ?? [canvas.width / 2, canvas.height / 2]));
        });
      },
      close() { ranks.reset(); input.grab(null); aim = null; stageEl.classList.remove('is-playing'); },
    });
    bus.on('net:closed', close);
    bus.on('player:vitals', () => {
      const mode = store.state.player.mode;
      if (mode === MODE.spirit || mode === MODE.duel) close();
    });
    render.onFrame(99, now => {
      if (!ui.panels.isOpen('shuriken')) return;
      const ms = Math.floor(now - zero);
      if (stage === 'play') {
        if (ms >= ROUND) finish();
        else {
          if (ms < 0 && Math.ceil(-ms / 600) < Math.ceil(-last / 600)) cue('bell', 1.3);
          if (ms >= 0 && (last < 0 || wave(ms) > wave(last))) cue('gong', 1.2);
          if (ms >= 25000 && Math.floor(ms / 1000) > Math.floor(last / 1000)) cue('alert', 1.35);
          round.advance(ms);
          last = ms;
        }
      }
      paint(g, bg, round, ms, prefs.calm() ? 0 : now, stage, best, record, aim);
    });
  },
});
