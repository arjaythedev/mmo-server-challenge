// HypePad's live tabs: the $SCAM market (chart, tape, trades), the TOP board and the energy bar. Every player gets
// the same price ticker; chart history and the board are asked for when the player opens a tab or clicks.
import { BY } from './net.js';
import { Chart } from './chart.js';
import { BUY, SELL, BPS, TOKEN, PRICE_SCALE, TRADE_MSG, quote, cashFor, tooBig, dollars, tokens, units } from './scam.js';
import { money } from '../render/hud.js';

const SLIP_BPS = 100n;              // a quote may move 1% before it fills
const TAPE = 12;
const FIRST = 1, LAST = 2;
const tfLabel = s => s % 86400 === 0 ? `${s / 86400}d` : s % 3600 === 0 ? `${s / 3600}h` : `${s / 60}m`;
const tzShift = t => t - new Date(t * 1000).getTimezoneOffset() * 60;       // the chart's axis reads like the clock

export class HypePad {
  /** app: the game client ({ net, hud, ui, cfg, me, co, city }); look(name) -> the look id shown on the board */
  constructor(app, look) {
    this.app = app; this.look = look; this.cfg = app.cfg.scam; this.tfs = this.cfg.timeframes;
    this.chart = new Chart(); this.reset();
    const { hud, net } = app, on = (t, f) => net.addEventListener(t, e => f(e.detail));
    hud.setChartRenderer(el => this.chart.mount(el));
    hud.addEventListener('view', e => this.view(e.detail.tab));
    hud.addEventListener('tf', e => { this.tf = e.detail.tf; this.chart.setData([], this.tfs[this.tf]); this.live = null; this.ask('market'); this.show(); });
    hud.addEventListener('board', e => { this.by = e.detail.by; this.ask('board'); });
    hud.addEventListener('trade', e => this.trade(e.detail.side === 'sell' ? SELL : BUY, e.detail.qty));
    on('ticker', t => this.ticker(t));
    on('market', m => { this.pool = { cash: m.poolCash, tokens: m.poolTokens, feeBps: m.feeBps, maxMoveBps: m.maxMoveBps }; this.price = m.price; this.ref = m.ref; this.mine = m.mine; this.show(); });
    on('candles', c => this.candles(c));
    on('fills', f => { for (const x of f.fills) this.tape.unshift({ t: x.t, side: x.side === BUY ? 'buy' : 'sell', price: dollars(x.price), qty: tokens(x.tokens) }); this.tape.length = Math.min(this.tape.length, TAPE); this.show(); });
    on('trade', t => this.filled(t));
    on('board', b => this.board(b));
    on('energy', e => { this.energy = { ...e, at: performance.now() }; this.shown = -1; this.tickEnergy(); });
    setInterval(() => this.tickEnergy(), 500);
  }

  reset() {
    this.topic = null; this.live = null; this.tf = 0; this.by = 'rp'; this.pool = null; this.price = 0; this.ref = 0; this.mine = 0n;
    this.tape = []; this.pieces = null; this.busy = 0; this.req = 0; this.energy = null; this.shown = -1;
  }

  // ------------------------------------------------------------ requests (only on the player's own clicks)

  view(tab) {
    const want = tab === 'market' ? 'market' : tab === 'board' ? 'board' : null;
    if (want === this.topic) return;
    this.topic = want;
    if (want) this.ask(want);
    if (want === 'market') this.show();
  }
  ask(topic) {
    if (this.topic !== topic) return;
    if (topic === 'market') { this.pieces = null; this.app.net.candles(this.tf); }
    else {
      this.app.net.board(BY[this.by === 'cash' ? 'cash' : 'lp']);
      const until = performance.now() + this.app.cfg.board.request_gap_ticks * 50, tick = () => {
        const left = Math.ceil((until - performance.now()) / 1000);
        this.app.hud.set({ board: { wait: Math.max(0, left) } });
        if (left > 0) this.boardTimer = setTimeout(tick, 250);
      };
      clearTimeout(this.boardTimer); tick();
    }
  }

  /** The ticker every player gets: the pool now and today's open. Extends the forming candle on the chart. */
  ticker(t) {
    const fee = this.cfg.fee_bps, move = this.cfg.max_move_bps;
    this.pool = { cash: t.cash, tokens: t.tokens, feeBps: this.pool?.feeBps ?? fee, maxMoveBps: this.pool?.maxMoveBps ?? move };
    this.price = t.tokens > 0n ? Number(t.cash * TOKEN * PRICE_SCALE / t.tokens) : 0; this.ref = t.ref;
    const secs = this.tfs[this.tf], bucket = Math.floor(Date.now() / 1000 / secs) * secs, px = dollars(this.price), k = this.live;
    if (this.topic === 'market' && k) {
      this.live = k.t === bucket ? { ...k, h: Math.max(k.h, px), l: Math.min(k.l, px), c: px } : { t: bucket, o: k.c, h: Math.max(k.c, px), l: Math.min(k.c, px), c: px, v: 0 };
      this.chart.update({ time: tzShift(this.live.t), open: this.live.o, high: this.live.h, low: this.live.l, close: this.live.c, volume: this.live.v });
    }
    this.show();
  }

  // ------------------------------------------------------------ market

  candles({ tf, flags, candles }) {
    if (tf !== this.tf) return;
    const list = candles.map(k => ({ time: tzShift(k.t), open: dollars(k.o), high: dollars(k.h), low: dollars(k.l), close: dollars(k.c), volume: k.v * 1000 }));
    if (flags & FIRST) this.pieces = [];
    if (this.pieces) {
      this.pieces.push(...list);
      if (flags & LAST) { this.chart.setData(this.pieces, this.tfs[tf]); this.pieces = null; const k = candles[candles.length - 1]; if (k) this.live = { t: k.t, o: dollars(k.o), h: dollars(k.h), l: dollars(k.l), c: dollars(k.c), v: k.v * 1000 }; }
    } else if (!flags) list.forEach(k => this.chart.update(k));
  }

  /** The order ticket's preview. BUY: amount in dollars to spend; SELL: amount in $SCAM tokens. */
  estimate(side, amount) {
    const p = this.pool, no = reason => ({ ok: false, reason });
    if (!p) return no('Market loading...');
    if (!(amount > 0)) return no(side === 'buy' ? 'Enter how many dollars to spend' : 'Enter how many $SCAM to sell');
    const lo = BigInt(this.cfg.min_trade), hi = BigInt(this.cfg.max_trade), spot = Number(p.cash) / tokens(p.tokens);
    const fee = `${Number(p.feeBps) / 100}%`;
    if (side === 'buy') {
      const pay = BigInt(Math.floor(amount / 1000)), cash = BigInt(this.app.co.cash || 0);
      if (pay < lo) return no(`Minimum buy is ${money(Number(lo) * 1000)}`);
      const got = quote(p, BUY, pay);
      const view = { pay: money(Number(pay) * 1000), get: `${+tokens(got).toFixed(3)} $SCAM`, avg: money(Number(pay) * 1000 / Math.max(1e-9, tokens(got))), impact: `${((Number(pay) / Math.max(1e-9, tokens(got)) / spot - 1) * 100).toFixed(2)}%`, fee, amountIn: pay, out: got };
      if (!got) return { ...view, ...no('More than the pool holds') };
      if (pay > hi) return { ...view, ...no(`Maximum per trade is ${money(Number(hi) * 1000)}`) };
      if (pay > cash) return { ...view, ...no('Not enough cash') };
      if (tooBig(p, BUY, pay, got)) return { ...view, ...no('Moves the price too much: buy less') };
      return { ...view, ok: true };
    }
    const want = units(amount);
    if (want > this.mine) return no(`You only have ${+tokens(this.mine).toFixed(3)} $SCAM`);
    const got = quote(p, SELL, want);
    if (!got) return no('Too small to sell');
    const view = { pay: `${+amount.toFixed(3)} $SCAM`, get: money(Number(got) * 1000), avg: money(Number(got) * 1000 / amount), impact: `${((1 - Number(got) / amount / spot) * 100).toFixed(2)}%`, fee, amountIn: want, out: got };
    if (got < lo || got > hi) return { ...view, ...no(`Trades must be ${money(Number(lo) * 1000)} to ${money(Number(hi) * 1000)}`) };
    if (tooBig(p, SELL, want, got)) return { ...view, ...no('Moves the price too much: sell less') };
    return { ...view, ok: true };
  }

  trade(side, amount) {
    if (this.busy) return;
    const e = this.estimate(side === SELL ? 'sell' : 'buy', amount);
    if (!e.ok) return this.app.ui.toast(e.reason, 'bad');
    this.busy = ++this.req;
    this.app.net.trade(this.busy, side, e.amountIn, e.out * (BPS - SLIP_BPS) / BPS);
    this.show();
  }

  /** Order-book view of the pool: how much $SCAM it takes to move the price to each level (before fees). */
  book() {
    const p = this.pool; if (!p) return [];
    const x = Number(p.cash), y = tokens(p.tokens), k = x * y, spot = x / y;
    return [5, 2, 1, 0.5, -0.5, -1, -2, -5].map(d => {
      const to = spot * (1 + d / 100), x2 = Math.sqrt(k * to), y2 = k / x2;
      return { side: d > 0 ? 'ask' : 'bid', price: to * 1000, qty: Math.abs(y - y2), pct: d };
    });
  }

  filled(t) {
    if (t.req !== this.busy) return;
    this.busy = 0; this.mine = t.tokens;
    if (t.status) this.app.ui.toast(TRADE_MSG[t.status] || 'That trade did not go through', 'bad');
    if (!t.status && this.live) {
      this.live.v += Number(t.side === BUY ? t.amountIn : t.amountOut) * 1000;
      this.chart.update({ time: tzShift(this.live.t), open: this.live.o, high: this.live.h, low: this.live.l, close: this.live.c, volume: this.live.v });
    }
    else if (t.side === BUY) this.app.ui.toast(`Bought ${+tokens(t.amountOut).toFixed(3)} $SCAM for ${money(Number(t.amountIn) * 1000)}`, 'gold');
    else this.app.ui.toast(`Sold ${+tokens(t.amountIn).toFixed(3)} $SCAM for ${money(Number(t.amountOut) * 1000)}`, 'gold');
    this.show();
  }

  show() {
    if (!this.pool) return;
    this.app.hud.set({ market: { scam: {
      sym: '$SCAM', price: dollars(this.price), change: this.ref ? this.price / this.ref - 1 : 0, mine: tokens(this.mine),
      tf: this.tf, tfs: this.tfs.map(tfLabel), tape: this.tape, busy: !!this.busy, estimate: (s, q) => this.estimate(s, q), cash: (this.app.co.cash || 0) * 1000, book: this.book(),
    } } });
  }

  // ------------------------------------------------------------ board

  board(b) {
    const look = this.look, row = r => ({ id: r.id, name: r.name, rank: r.rank, rp: r.rp, cash: r.earned * 1000, p: look(r.name) });
    this.app.hud.set({ board: { by: b.by === BY.cash ? 'cash' : 'rp', top: b.top.map(row), me: { ...row(b.me), pos: b.pos }, online: b.online } });
  }

  // ------------------------------------------------------------ energy

  /** Energy now, worked out from the server's last word: { value, max, regenMs, untilNext }. */
  energyNow(now = performance.now()) {
    const e = this.energy; if (!e) return null;
    if (e.value >= e.max) return { value: e.max, max: e.max, regenMs: e.regenMs, untilNext: 0 };
    const gone = now - e.at, gained = gone < e.nextMs ? 0 : 1 + Math.floor((gone - e.nextMs) / e.regenMs), value = Math.min(e.max, e.value + gained);
    return { value, max: e.max, regenMs: e.regenMs, untilNext: value >= e.max ? 0 : e.nextMs + gained * e.regenMs - gone };
  }
  /** Milliseconds until energy reaches `need`. */
  waitFor(need) {
    const n = this.energyNow(); if (!n || n.value >= need) return 0;
    return n.untilNext + (need - n.value - 1) * n.regenMs;
  }
  costOf(kind) { const c = this.app.cfg.energy; return kind ? c.poach_cost : c.pitch_cost; }
  tickEnergy() {
    const n = this.energyNow(); if (!n || n.value === this.shown) return;
    this.shown = n.value;
    this.app.hud.set({ wallet: { energy: n.value, energy_max: n.max, regen_s: n.regenMs / 1000 } });
    if (this.app.me.id) this.app.city?.setEnergy?.(this.app.me.id, { value: n.value, max: n.max, regenPerMin: 60000 / n.regenMs });
  }
}

/** "m:ss" for a wait in milliseconds. */
export const clock = ms => { const s = Math.ceil(ms / 1000); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
