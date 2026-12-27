import { ranking } from '../../ui/ranking.js';
import { relativeTo } from '../../core/assets.js';
import { feature } from '../../core/context.js';
import { $ } from '../../core/dom.js';
import { ORDER } from '../../core/interactions.js';
import { MODE } from '../../net/index.js';
import { caldera } from './caldera.js';
import { grade, DURATION, Round, wave } from './model.js';
import { paint, type Stage } from './paint.js';

declare module '../../ui/panels.js' {
  interface GamePanels { leap: void }
}
declare module '../../core/events.js' {
  interface GameEvents { 'leap:cue': { sound: string; rate: number } }
}

const own = relativeTo(import.meta.url);

export default feature({
  name: 'leap',
  markup: { leap: own.html('game.html') },
  styles: [own.css('game.css')],
  cues: { 'leap:cue': c => ({ ...c, vol: c.sound === 'tick' ? 0.28 : 0.65 }) },
  install(ctx) {
    const { bus, commands, game, input, interactions, prefs, render, store, ui } = ctx;
    const dojo = game.places.villages.find(v => v.clan === 0)!.dojo;
    const player = store.state.player;
    const near = () => {
      if (!player.joined || player.mode === MODE.spirit || player.mode === MODE.duel) return false;
      const at = commands.run('ninjas.at', player.id);
      return at && Math.hypot(at[0] - dojo[0], at[1] - dojo[1]) <= game.places.near;
    };
    interactions.add({
      order: ORDER.dojo,
      prompt: () => near() ? { html: ui.ctl('F', 'Use') + ' Play Ember Leap' } : null,
      use() {
        if (!near()) return false;
        ui.panels.open('leap');
        return true;
      },
    });

    const canvas = $<HTMLCanvasElement>('#leap canvas'), g = canvas.getContext('2d')!;
    const start = $<HTMLButtonElement>('.caldera-go'), status = $('.caldera-status');
    const portrait = matchMedia('(max-aspect-ratio: 6/5)');
    const cue = (sound: string, rate = 1) => bus.emit('leap:cue', { sound, rate });
    let stage: Stage = 'ready', round = new Round(), zero = 0, last = 0, best = 0, record = false;
    let bg: HTMLCanvasElement;
    const resize = () => {
      canvas.width = portrait.matches ? 300 : 480;
      canvas.height = portrait.matches ? 400 : 270;
      bg = caldera(canvas.width, canvas.height);
    };
    portrait.addEventListener('change', () => { if (ui.panels.isOpen('leap')) resize(); });
    const close = () => { if (ui.panels.isOpen('leap')) ui.panels.close(); };
    const ranks = ranking(ctx, 'leap', start, grade, seed => {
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
      if (f.points > 0) cue(f.points > 200 ? 'bonus' : 'coin', 1 + Math.min(round.chain, 12) / 24);
      else cue('boom');
    };
    const jump = () => {
      const ms = Math.floor(performance.now() - zero);
      if (stage !== 'play' || ms < 0 || ms >= DURATION) return;
      update(ms);
      if (round.jump()) cue('jump', round.jumps === 1 ? 1 : 1.4);
    };
    canvas.addEventListener('pointerdown', e => {
      if (e.button !== 0 || !e.isPrimary) return;
      e.preventDefault();
      jump();
    });
    start.addEventListener('click', ranks.begin);

    ui.panels.register({
      id: 'leap',
      open() {
        resize();
        best = ctx.commands.run('ninja.best', 'leap') ?? 0;
        stage = 'ready';
        start.textContent = 'Start round';
        start.hidden = false;
        start.focus();
        status.textContent = 'Tap or press Space to jump. Jump again in the air for high rings.';
        input.grab(e => {
          if (ranks.key(e, stage === 'play', close)) return;
          if ('repeat' in e && e.repeat) return;
          if (e.key === 'ArrowUp' || e.key === ' ' || e.key === 'Enter') { e.preventDefault(); jump(); }
        });
      },
      close() { ranks.reset(); input.grab(null); },
    });
    bus.on('net:closed', close);
    bus.on('player:vitals', () => { if (player.mode === MODE.spirit || player.mode === MODE.duel) close(); });
    render.onFrame(99, now => {
      if (!ui.panels.isOpen('leap')) return;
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
