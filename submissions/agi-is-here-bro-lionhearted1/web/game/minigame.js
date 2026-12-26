// Shared plumbing for the two replayed minigames: open the art scene plus our HUD overlay, run the
// simulation at a fixed 60 steps per second, send the inputs, wait for the server's verdict.
export const STEP_MS = 1000 / 60;

export class Minigame {
  constructor(app, { scene, hud, hudClass }) {
    this.app = app; this.sceneKey = scene; this.hudKey = hud;
    if (!app.game.scene.getScene(hud)) app.game.scene.add(hud, hudClass);
    this.onKey = e => this.key(e, true); this.onKeyUp = e => this.key(e, false);
  }
  get art() { return this.app.game.scene.getScene(this.sceneKey); }

  start(gs) {
    this.gs = gs; this.inputs = []; this.acc = 0; this.ended = false; this.verdict = null;
    const { game } = this.app;
    game.scene.start(this.sceneKey, { shake: this.app.settings().shake, ...this.sceneData?.() });
    game.scene.start(this.hudKey, { ctl: this });
    game.scene.bringToTop(this.hudKey);
    addEventListener('keydown', this.onKey); addEventListener('keyup', this.onKeyUp);
    this.begin();
  }

  /** Called by the HUD scene every frame. */
  frame(delta) {
    if (!this.ended) {
      this.acc = Math.min(this.acc + delta, STEP_MS * 10);
      while (this.acc >= STEP_MS && !this.ended) { this.acc -= STEP_MS; this.step(); }
    }
    this.draw(delta);
  }

  async end(stepNo, linger) {
    if (this.ended) return;
    this.ended = true;
    removeEventListener('keydown', this.onKey); removeEventListener('keyup', this.onKeyUp);
    this.app.net.finish(this.gs.id, stepNo, this.inputs);
    const verdict = new Promise(res => { this.verdict = res; });
    await new Promise(r => setTimeout(r, linger));
    const v = await Promise.race([verdict, new Promise(r => setTimeout(() => r(null), 5000))]);
    const next = await this.showResult(v);
    this.close();
    return next;
  }

  /** The server's GAME_RESULT or GAME_REJECT for this game. */
  settle(msg) { this.verdict?.(msg); }

  close() {
    const { game } = this.app;
    removeEventListener('keydown', this.onKey); removeEventListener('keyup', this.onKeyUp);
    game.scene.stop(this.hudKey); game.scene.stop(this.sceneKey);
    this.teardown?.();
    this.app.minigameClosed();
  }

  quit() { this.end(this.stepNo(), 0); }
}

export function moneyK(k) {
  const v = Math.abs(k) * 1000, s = k < 0 ? '-' : '+';
  return s + (v >= 1e9 ? `$${(v / 1e9).toFixed(1)}B` : v >= 1e6 ? `$${(v / 1e6).toFixed(1)}M` : `$${Math.round(v / 1e3)}K`);
}

export function rewardRows(v, lpName = 'LP') {
  if (!v) return [{ icon: 'rp', text: 'No answer from the server', good: false }];
  if (v.reason === 4) return [{ icon: 'rp', text: 'The server lost this game (it timed out or restarted)', good: false }];
  if (v.reason) return [{ icon: 'rp', text: 'The server could not verify this game', good: false }];
  const rows = [];
  if (v.cash) rows.push({ icon: 'cash', text: moneyK(v.cash), good: v.cash > 0 });
  rows.push({ icon: 'rp', text: `${v.lp >= 0 ? '+' : ''}${v.lp} ${lpName}`, good: v.lp >= 0 });
  return rows;
}
