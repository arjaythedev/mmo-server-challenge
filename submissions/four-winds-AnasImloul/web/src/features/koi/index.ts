import { ranking } from '../../ui/ranking.js';
import { relativeTo } from '../../core/assets.js';
import { feature } from '../../core/context.js';
import { $ } from '../../core/dom.js';
import { ORDER } from '../../core/interactions.js';
import { MODE } from '../../net/index.js';
import { river } from './river.js';
import { grade, DURATION, Round, spacing, wave } from './model.js';
import { paint, type Stage } from './paint.js';

declare module '../../ui/panels.js' {
  interface GamePanels { koi: void }
}
declare module '../../core/events.js' {
  interface GameEvents { 'koi:cue': { sound: string; rate: number } }
}

const own = relativeTo(import.meta.url);

export default feature({
  name: 'koi',
  markup: { koi: own.html('game.html') },
  styles: [own.css('game.css')],
  cues: { 'koi:cue': c => ({ ...c, vol: c.sound === 'tick' ? 0.28 : 0.65 }) },
  install(ctx) {
    const { bus, commands, game, input, interactions, prefs, render, store, ui } = ctx;
    const dojo = game.places.villages.find(v => v.clan === 1)!.dojo;
    const player = store.state.player;
    const near = () => {
      if (!player.joined || player.mode === MODE.spirit || player.mode === MODE.duel) return false;
      const at = commands.run('ninjas.at', player.id);
      return at && Math.hypot(at[0] - dojo[0], at[1] - dojo[1]) <= game.places.near;
    };
    interactions.add({
      order: ORDER.dojo,
      prompt: () => near() ? { html: ui.ctl('F', 'Use') + ' Play Koi Rush' } : null,
      use() {
        if (!near()) return false;
        ui.panels.open('koi');
        return true;
      },
    });

    const canvas = $<HTMLCanvasElement>('#koi canvas'), g = canvas.getContext('2d')!;
    const start = $<HTMLButtonElement>('.river-go'), status = $('.river-status');
    const portrait = matchMedia('(max-aspect-ratio: 6/5)');
    const cue = (sound: string, rate = 1) => bus.emit('koi:cue', { sound, rate });
    let stage: Stage = 'ready', round = new Round(), zero = 0, last = 0, best = 0, record = false;
    let bg: HTMLCanvasElement;
    const resize = () => {
      canvas.width = portrait.matches ? 300 : 480;
      canvas.height = portrait.matches ? 400 : 270;
      bg = river(canvas.width, canvas.height);
    };
    portrait.addEventListener('change', () => { if (ui.panels.isOpen('koi')) resize(); });
    const close = () => { if (ui.panels.isOpen('koi')) ui.panels.close(); };
    const ranks = ranking(ctx, 'koi', start, grade, seed => {
      if (stage === 'play') return;
      round = new Round(seed);
      zero = performance.now() + 1800;
      last = -1801;
      stage = 'play';
      start.hidden = true;
      status.textContent = 'Get ready';
    });
    const finish = () => {
      stage = 'result';
      ranks.finish(round);
      record = round.score > best;
      if (record) {
        best = round.score;
      }
      cue(record ? 'bonus' : 'gong');
      start.textContent = 'Play again';
      start.hidden = false;
      status.textContent = 'Score ' + round.score + '. Personal best ' + best;
    };

    const update = (ms: number) => {
      const prev = round.feedback;
      round.advance(ms);
      const f = round.feedback;
      if (prev === f) return;
      if (f.points > 0) cue(f.points > 500 ? 'bonus' : 'coin', 1 + Math.min(round.chain, 12) / 24);
      else cue(f.points < 0 ? 'splash' : 'bubble');
    };
    const steer = (lane: number) => {
      const ms = Math.floor(performance.now() - zero);
      if (stage !== 'play' || ms >= DURATION) return;
      update(ms);
      round.steer(lane);
    };
    const point = (e: PointerEvent) => {
      if (!e.isPrimary || !(e.buttons & 1)) return;
      e.preventDefault();
      const bounds = canvas.getBoundingClientRect();
      const x = (e.clientX - bounds.left) * canvas.width / bounds.width;
      steer(Math.round(2 + (x - canvas.width / 2) / spacing(canvas.width)));
    };
    canvas.addEventListener('pointerdown', point);
    canvas.addEventListener('pointermove', point);
    start.addEventListener('click', ranks.begin);

    ui.panels.register({
      id: 'koi',
      open() {
        resize();
        best = ctx.commands.run('ninja.best', 'koi') ?? 0;
        stage = 'ready';
        start.textContent = 'Start round';
        start.hidden = false;
        start.focus();
        status.textContent = 'Tap a lane or use left and right arrows. Collect pearls and dodge rocks.';
        input.grab(e => {
          if (ranks.key(e, stage === 'play', close)) return;
          if ('repeat' in e && e.repeat) return;
          const key = e.key.toLowerCase();
          if (key === 'arrowleft' || key === 'a') { e.preventDefault(); steer(round.target - 1); }
          if (key === 'arrowright' || key === 'd') { e.preventDefault(); steer(round.target + 1); }
        });
      },
      close() { ranks.reset(); input.grab(null); },
    });
    bus.on('net:closed', close);
    bus.on('player:vitals', () => { if (player.mode === MODE.spirit || player.mode === MODE.duel) close(); });
    render.onFrame(99, now => {
      if (!ui.panels.isOpen('koi')) return;
      const ms = Math.floor(now - zero);
      if (stage === 'play') {
        if (ms >= DURATION) { round.advance(DURATION); finish(); }
        else {
          if (ms < 0 && Math.ceil(-ms / 600) < Math.ceil(-last / 600)) cue('bell', 1.3);
          if (ms >= 0 && (last < 0 || wave(ms) > wave(last))) cue('gong', 1.2);
          if (ms >= 25000 && Math.floor(ms / 1000) > Math.floor(last / 1000)) cue('tick');
          update(ms);
          last = ms;
        }
      }
      paint(g, bg, round, ms, prefs.calm() ? 0 : now, stage, best, record);
    });
  },
});
