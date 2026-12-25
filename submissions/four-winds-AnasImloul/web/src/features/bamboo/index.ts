import { ranking } from '../../ui/ranking.js';
import { relativeTo } from '../../core/assets.js';
import { feature } from '../../core/context.js';
import { $ } from '../../core/dom.js';
import { ORDER } from '../../core/interactions.js';
import { capture } from '../../input/input.js';
import { MODE } from '../../net/index.js';
import { grove } from './grove.js';
import { grade, DURATION, Round, wave, type Point } from './model.js';
import { paint, type Stage } from './paint.js';

declare module '../../ui/panels.js' {
  interface GamePanels { bamboo: void }
}
declare module '../../core/events.js' {
  interface GameEvents { 'bamboo:cue': { sound: string; rate: number } }
}

const own = relativeTo(import.meta.url);

export default feature({
  name: 'bamboo',
  markup: { bamboo: own.html('game.html') },
  styles: [own.css('game.css')],
  cues: { 'bamboo:cue': c => ({ ...c, vol: 0.6 }) },
  install(ctx) {
    const { bus, commands, game, input, interactions, prefs, render, store, ui } = ctx;
    const dojo = game.places.villages.find(v => v.clan === 2)!.dojo;
    const player = store.state.player;
    const near = () => {
      if (!player.joined || player.mode === MODE.spirit || player.mode === MODE.duel) return false;
      const at = commands.run('ninjas.at', player.id);
      return at && Math.hypot(at[0] - dojo[0], at[1] - dojo[1]) <= game.places.near;
    };
    interactions.add({
      order: ORDER.dojo,
      prompt: () => near() ? { html: ui.ctl('F', 'Use') + ' Play Bamboo Slash' } : null,
      use() {
        if (!near()) return false;
        ui.panels.open('bamboo');
        return true;
      },
    });

    const canvas = $<HTMLCanvasElement>('#bamboo canvas'), g = canvas.getContext('2d')!;
    const start = $<HTMLButtonElement>('.grove-go'), status = $('.grove-status');
    const portrait = matchMedia('(max-aspect-ratio: 6/5)');
    const cue = (sound: string, rate = 1) => bus.emit('bamboo:cue', { sound, rate });
    let stage: Stage = 'ready', round = new Round(), zero = 0, last = 0, best = 0, record = false;
    let bg: HTMLCanvasElement, pointer: number | null = null, lastKey = -Infinity;
    const release = () => { pointer = null; round.release(); };
    const resize = () => {
      release();
      round.trail = [];
      round.cuts = [];
      canvas.width = portrait.matches ? 300 : 480;
      canvas.height = portrait.matches ? 400 : 270;
      bg = grove(canvas.width, canvas.height);
    };
    portrait.addEventListener('change', () => { if (ui.panels.isOpen('bamboo')) resize(); });
    const close = () => { if (ui.panels.isOpen('bamboo')) ui.panels.close(); };
    const ranks = ranking(ctx, 'bamboo', start, grade, seed => {
      if (stage === 'play') return;
      round = new Round(seed);
      zero = performance.now() + 1800;
      last = -1801;
      stage = 'play';
      start.hidden = true;
      status.textContent = 'Get ready';
    });
    const finish = () => {
      release();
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

    const swipe = (p: Point) => {
      for (const cut of round.swipe(p, Math.floor(performance.now() - zero), canvas.width, canvas.height)) {
        const sound = cut.kind === 'bomb' ? 'boom' : cut.kind === 'spirit' ? 'spirit' : 'leaf';
        cue(sound, 1 + Math.min(cut.combo, 5) * 0.1);
        if (cut.combo === 3) cue('coin');
      }
    };
    const drag = (e: PointerEvent) => {
      if (pointer !== e.pointerId) return;
      const r = canvas.getBoundingClientRect();
      swipe({ x: (e.clientX - r.left) * canvas.width / r.width, y: (e.clientY - r.top) * canvas.height / r.height });
    };
    canvas.addEventListener('pointerdown', e => {
      if (stage !== 'play' || !e.isPrimary || e.button !== 0 || pointer !== null) return;
      e.preventDefault();
      pointer = e.pointerId;
      capture(canvas, pointer);
      drag(e);
      cue('whoosh');
    });
    canvas.addEventListener('pointermove', drag);
    canvas.addEventListener('pointerup', e => { if (pointer === e.pointerId) { drag(e); release(); } });
    for (const name of ['pointercancel', 'lostpointercapture'] as const) {
      canvas.addEventListener(name, e => { if (pointer === e.pointerId) release(); });
    }
    canvas.addEventListener('contextmenu', e => e.preventDefault());
    window.addEventListener('blur', release);
    start.addEventListener('click', ranks.begin);

    ui.panels.register({
      id: 'bamboo',
      open() {
        resize();
        best = ctx.commands.run('ninja.best', 'bamboo') ?? 0;
        stage = 'ready';
        start.textContent = 'Start round';
        start.hidden = false;
        start.focus();
        status.textContent = 'Swipe to slice. Up, right and down arrows cut high, middle and low.';
        input.grab(e => {
          if (ranks.key(e, stage === 'play', close)) return;
          if ('repeat' in e && e.repeat) return;
          if (stage !== 'play' || pointer !== null || !e.key.startsWith('Arrow')) return;
          e.preventDefault();
          const now = performance.now();
          if (now - lastKey < 240) return;
          lastKey = now;
          const y = canvas.height * (e.key === 'ArrowUp' ? 0.35 : e.key === 'ArrowDown' ? 0.7 : 0.52);
          swipe({ x: 0, y });
          swipe({ x: canvas.width, y });
          round.release();
          cue('whoosh');
        });
      },
      close() { ranks.reset(); release(); input.grab(null); },
    });
    bus.on('net:closed', close);
    bus.on('player:vitals', () => { if (player.mode === MODE.spirit || player.mode === MODE.duel) close(); });
    render.onFrame(99, now => {
      if (!ui.panels.isOpen('bamboo')) return;
      const ms = Math.floor(now - zero);
      if (stage === 'play') {
        if (ms >= DURATION) finish();
        else {
          if (ms < 0 && Math.ceil(-ms / 600) < Math.ceil(-last / 600)) cue('bell', 1.3);
          if (ms >= 0 && (last < 0 || wave(ms) > wave(last))) cue('gong', 1.2);
          if (ms >= 25000 && Math.floor(ms / 1000) > Math.floor(last / 1000)) cue('tick', 1.3);
          round.advance(ms);
          last = ms;
        }
      }
      paint(g, bg, round, ms, prefs.calm() ? 0 : now, stage, best, record);
    });
  },
});
