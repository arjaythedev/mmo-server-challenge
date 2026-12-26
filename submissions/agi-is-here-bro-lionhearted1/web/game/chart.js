// The MARKET tab's candle chart, drawn with the vendored chart library (web/lib, loaded on first use, never
// from a CDN). One chart lives on one element and keeps its zoom while new candles stream in.
//   const ch = new Chart(); hud.setChartRenderer(el => ch.mount(el)); ch.setData(candles); ch.update(candle)
//   candles: [{ time (unix s), open, high, low, close, volume }] in dollars

const SRC = new URL('../lib/lightweight-charts.standalone.production.js', import.meta.url).href;
const UP = '#63c74d', DOWN = '#e43b44', BG = '#262b44', GRID = '#3a4466', TEXT = '#c0cbdc';
let lib = null;
const load = () => lib ??= window.LightweightCharts ? Promise.resolve(window.LightweightCharts) : new Promise((ok, fail) => {
  const s = document.createElement('script'); s.src = SRC; s.onload = () => ok(window.LightweightCharts); s.onerror = () => { lib = null; fail(new Error('chart failed to load')); };
  document.head.appendChild(s);
});
const fmt = p => p >= 1e6 ? `$${(p / 1e6).toFixed(2)}M` : p >= 1e4 ? `$${(p / 1e3).toFixed(1)}K` : p >= 1 ? `$${p.toFixed(2)}` : `$${p.toPrecision(3)}`;

export class Chart {
  constructor() { this.el = null; this.chart = null; this.data = []; this.secs = 60; }

  mount(el) {
    if (this.el === el) return;
    this.chart?.remove(); this.chart = null; this.el = el;
    load().then(L => {
      if (this.el !== el || this.chart) return;
      const c = this.chart = L.createChart(el, {
        autoSize: true,
        layout: { background: { type: 'solid', color: BG }, textColor: TEXT, fontFamily: 'KenneyMini, monospace', fontSize: 11, attributionLogo: false },
        grid: { vertLines: { color: GRID }, horzLines: { color: GRID } },
        rightPriceScale: { borderColor: GRID }, timeScale: { borderColor: GRID, timeVisible: true, secondsVisible: false, rightOffset: 2 },
        crosshair: { vertLine: { color: '#8b9bb4', labelBackgroundColor: GRID }, horzLine: { color: '#8b9bb4', labelBackgroundColor: GRID } },
        localization: { priceFormatter: fmt },
        handleScale: { axisDoubleClickReset: { price: true, time: true }, axisPressedMouseMove: { price: true, time: true }, mouseWheel: true, pinch: true },
        handleScroll: { mouseWheel: true, pressedMouseMove: true, horzTouchDrag: true, vertTouchDrag: false },
      });
      this.candles = c.addCandlestickSeries({ upColor: UP, downColor: DOWN, borderUpColor: UP, borderDownColor: DOWN, wickUpColor: UP, wickDownColor: DOWN, priceLineColor: '#fdbe53' });
      this.volume = c.addHistogramSeries({ priceScaleId: '', priceFormat: { type: 'volume' }, lastValueVisible: false, priceLineVisible: false });
      this.volume.priceScale().applyOptions({ scaleMargins: { top: 0.8, bottom: 0 } });
      this.candles.priceScale().applyOptions({ scaleMargins: { top: 0.12, bottom: 0.24 } });
      this.tools(el);
      c.subscribeCrosshairMove(p => this.legend(p?.seriesData?.get(this.candles) ? this.data.find(k => k.time === p.time) : null));
      this.draw(true);
    }).catch(() => { if (this.el === el) el.textContent = 'Charts could not load.'; });
  }

  /** Top-left: AUTO / LOG / % / FIT, like the trading apps (double-click an axis also resets it), and an OHLCV readout. */
  tools(el) {
    if (getComputedStyle(el).position === 'static') el.style.position = 'relative';
    const bar = this.bar = document.createElement('div'), info = this.info = document.createElement('div');
    bar.style.cssText = 'position:absolute;left:4px;top:3px;z-index:3;display:flex;gap:3px';
    info.style.cssText = 'position:absolute;left:4px;top:24px;z-index:3;font:11px KenneyMini,monospace;color:#c0cbdc;pointer-events:none;text-shadow:1px 1px 0 #262b44';
    const btn = (label, title, on) => { const b = document.createElement('button'); b.textContent = label; b.title = title;
      b.style.cssText = 'font:11px KenneyMini,monospace;padding:1px 5px;background:#3a4466;color:#c0cbdc;border:1px solid #52607c;cursor:pointer';
      b.onclick = e => { e.stopPropagation(); on(); this.sync(); }; bar.appendChild(b); return b; };
    const ps = () => this.candles.priceScale();
    this.btns = {
      auto: btn('AUTO', 'Auto-scale the price axis (double-click the price axis does the same)', () => ps().applyOptions({ autoScale: !ps().options().autoScale })),
      log: btn('LOG', 'Logarithmic price scale', () => ps().applyOptions({ mode: ps().options().mode === 1 ? 0 : 1, autoScale: true })),
      pct: btn('%', 'Percent scale from the first visible candle', () => ps().applyOptions({ mode: ps().options().mode === 2 ? 0 : 2, autoScale: true })),
      fit: btn('FIT', 'Show all candles', () => { this.chart.timeScale().fitContent(); ps().applyOptions({ autoScale: true }); }),
    };
    el.append(bar, info);
    el.addEventListener('mouseup', () => setTimeout(() => this.sync(), 0));
    el.addEventListener('dblclick', () => setTimeout(() => this.sync(), 0));
    this.sync();
  }
  sync() {
    if (!this.btns) return;
    const o = this.candles.priceScale().options(), on = (b, v) => { b.style.background = v ? '#fdbe53' : '#3a4466'; b.style.color = v ? '#262b44' : '#c0cbdc'; };
    on(this.btns.auto, o.autoScale); on(this.btns.log, o.mode === 1); on(this.btns.pct, o.mode === 2);
  }
  legend(k) {
    if (!this.info) return;
    k ||= this.data[this.data.length - 1];
    if (!k) { this.info.textContent = ''; return; }
    const ch = k.open ? (k.close / k.open - 1) * 100 : 0, col = k.close >= k.open ? UP : DOWN;
    this.info.innerHTML = `O <b style="color:${col}">${fmt(k.open)}</b> H <b style="color:${col}">${fmt(k.high)}</b> L <b style="color:${col}">${fmt(k.low)}</b> C <b style="color:${col}">${fmt(k.close)}</b> <b style="color:${col}">${ch >= 0 ? '+' : ''}${ch.toFixed(2)}%</b> V ${fmt(k.volume).replace('$', '$')}`;
  }

  /** Replaces every candle (a new timeframe or a fresh history). */
  setData(candles, secs = this.secs) { this.data = candles.slice(); this.secs = secs; this.draw(true); }

  /** Adds or replaces the newest candle. */
  update(k) {
    const last = this.data[this.data.length - 1];
    if (last && k.time < last.time) return;
    if (last && k.time === last.time) this.data[this.data.length - 1] = k; else this.data.push(k);
    if (!this.chart) return;
    this.candles.update(bar(k)); this.volume.update(vol(k));
    this.legend();
  }

  draw(fit) {
    if (!this.chart) return;
    this.chart.applyOptions({ timeScale: { secondsVisible: this.secs < 60 } });
    this.candles.setData(this.data.map(bar)); this.volume.setData(this.data.map(vol));
    if (fit) this.chart.timeScale().scrollToRealTime();
    this.legend();
  }
}
const bar = k => ({ time: k.time, open: k.open, high: k.high, low: k.low, close: k.close });
const vol = k => ({ time: k.time, value: k.volume, color: k.close >= k.open ? 'rgba(99,199,77,.45)' : 'rgba(228,59,68,.45)' });
