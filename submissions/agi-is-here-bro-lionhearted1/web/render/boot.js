// Start screen (its markup and first paint are in index.html, so it shows before any game code arrives). This takes
// over its loading bar, tracks the real downloads, then opens the screen onto the live city with a gold iris, the same
// look as the pitch transition. With Reduce motion on (the game's setting or the system's) it fades instead.
//   const boot = new Boot({ config: 1, city: 6, ... })   every part and its weight up front, so the bar never runs ahead
//   boot.track('config', 1, promise)             a part that is done when the promise settles
//   boot.follow('city', 6, () => 0..1)           a part read every 50 ms until it reports 1
//   boot.part('clips', 4)(fraction)              a part you report yourself, 0..1
//   await boot.ready(25000)                      every part done, or the time limit (the game never waits forever)
//   await boot.reveal(onOpen)                    the iris opens (onOpen runs as it starts) and the start screen is removed
// The jokes under the bar and the small-print disclaimer come from assets/loading_screen.json.

const calm = () => { try { return matchMedia('(prefers-reduced-motion: reduce)').matches || !!JSON.parse(localStorage.getItem('agiisherebro.settings') || '{}').reduceMotion; } catch { return false; } };

export class Boot {
  constructor(plan = {}) {
    this.el = document.getElementById('boot');
    this.parts = new Map(Object.entries(plan).map(([name, w]) => [name, { w, f: 0 }])); this.waiters = []; this.shown = window.__bootCrawl?.() || 0; this.floor = this.shown;
    window.__bootTook = true;                                     // the page's own crawl stops here
    if (!this.el) return;
    this.fill = this.el.querySelector('.bt-fill'); this.run = this.el.querySelector('.bt-run'); this.pct = this.el.querySelector('.bt-pct');
    const draw = () => {                                          // ease the bar toward the real figure, never backwards
      if (!this.el.isConnected) return;
      const target = this.floor + (1 - this.floor) * this.fraction();
      this.shown += (target - this.shown) * 0.12; if (target - this.shown < 0.002) this.shown = target;
      const w = this.shown * 100;
      this.fill.style.width = `calc(${w}% - 4px)`; this.run.style.left = `${w}%`; this.pct.textContent = `${Math.floor(w)}%`;
      requestAnimationFrame(draw);
    };
    requestAnimationFrame(draw);
  }
  fraction() { let w = 0, d = 0; for (const p of this.parts.values()) { w += p.w; d += p.w * p.f; } return w ? d / w : 0; }
  part(name, weight) {
    const p = this.parts.get(name) || { w: weight, f: 0 }; this.parts.set(name, p);
    return f => { p.f = Math.max(p.f, Math.min(1, +f || 0)); this.check(); };
  }
  track(name, weight, promise) { const set = this.part(name, weight); Promise.resolve(promise).then(() => set(1), () => set(1)); return promise; }
  follow(name, weight, read) {
    const set = this.part(name, weight);
    const t = setInterval(() => { let f = 0; try { f = read(); } catch { /* not there yet */ } set(f); if (f >= 1) clearInterval(t); }, 50);
  }
  check() { if (this.fraction() >= 1) { this.waiters.forEach(r => r()); this.waiters = []; } }
  ready(limitMs = 25000) {
    return new Promise(r => { if (this.fraction() >= 1) return r(); this.waiters.push(r); setTimeout(r, limitMs); });
  }

  /** Loading is done: the bar fills, the founder hops, then the start screen opens onto the city. */
  async reveal(onOpen = () => {}) {
    const el = this.el; if (!el) { onOpen(); return; }
    clearInterval(window.__bootTips);
    const cfg = await Promise.race([window.__bootTipsReady, new Promise(r => setTimeout(() => r({}), 300))]) || {};
    for (const p of this.parts.values()) p.f = 1;
    this.floor = 1; this.shown = 0.999;   // the bar lands on 100% before it opens
    window.__bootSay?.(cfg.ready || 'Ready!'); el.classList.add('done');
    await new Promise(r => setTimeout(r, 650));
    onOpen();   // whatever goes underneath (the title card) starts its own entrance now, while the screen opens
    if (calm()) {
      el.style.transition = 'opacity .35s'; el.style.opacity = 0;
      await new Promise(r => setTimeout(r, 380)); el.remove(); return;
    }
    // the iris: a hole that grows from the middle in whole-pixel steps, ringed in gold, with four sparkles riding it
    const ring = el.querySelector('.bt-ring'), sparks = [...ring.querySelectorAll('u')];
    const W = innerWidth, H = innerHeight, cx = W / 2, cy = H / 2, max = Math.hypot(W, H) / 2 + 24, STEP = 6;
    const mid = el.querySelector('.bt-mid'); mid.style.transition = 'opacity .25s, transform .25s'; mid.style.opacity = 0; mid.style.transform = 'translate(-50%,-50%) scale(.92)';
    ring.style.display = 'block';
    const T = 900, t0 = performance.now();
    await new Promise(done => {
      const frame = now => {
        const p = Math.min(1, (now - t0) / T), e = p < 0.5 ? 4 * p * p * p : 1 - (-2 * p + 2) ** 3 / 2;   // ease in-out
        const r = Math.max(0, Math.round((e * max) / STEP) * STEP);
        const hole = `radial-gradient(circle at ${cx}px ${cy}px, transparent ${r}px, #000 ${r + 0.5}px)`;
        el.style.webkitMaskImage = hole; el.style.maskImage = hole;
        const d = r * 2 + 10; Object.assign(ring.style, { width: `${d}px`, height: `${d}px`, left: `${cx - d / 2}px`, top: `${cy - d / 2}px`, opacity: r < 4 ? 0 : 1 });
        sparks.forEach((s, i) => { const a = now / 700 + (i * Math.PI) / 2; s.style.transform = `translate(${Math.cos(a) * (r + 5)}px, ${Math.sin(a) * (r + 5)}px)`; });
        if (p < 1) requestAnimationFrame(frame); else done();
      };
      requestAnimationFrame(frame);
    });
    el.remove();
  }
}
