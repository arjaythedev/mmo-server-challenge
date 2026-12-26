// The market and the church: one handbill, filled from the game's numbers. At a market it shows what the living want now, the seeds,
// the upgrades and the plots; at the church it shows what everyone has offered and how far the castle is rebuilt.
// Words come from texts.js, prices and counts from the game; it holds no rule.
import * as T from '../texts.js';
import { CROPS, OFFER_DIVISOR, MAX_BOUGHT as F_MAX_BOUGHT, tilePrice } from '../farm.js';
import { P } from './prints.js';
import { INK, PAPER, RED, OCHRE, VERD, WOAD } from './ink.js';
import { box, restyle, icon, fit } from './paper.js';

const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };
const cropIcon = (size, scale, c, ripe) => icon(size, size, (x) => P.crop(x, size / 2, size / 2 + 1, scale, c, ripe));
const TILE_STEP = tilePrice(2) - tilePrice(1);
const SENDER_COLOUR = [VERD, OCHRE, WOAD];

// opts: { game, root (the #shop element), onSell(): called after the sell button is pressed }
export function createMarket({ game, root, keepFocus, release, touch = false }) {
  const cache = {};
  const set = (k, v, node) => { if (cache[k] !== v) { cache[k] = v; node.textContent = v; } };
  // a slip button: the sentence, and at the right end a key cap (none on a touch screen)
  const keyed = (cls, key) => { const b = el('button', cls), t = el('span', 'txt'); b.append(t); if (!touch) b.append(el('kbd', 'keycap', key)); b.txt = t; return b; };
  const rows = { seeds: [], up: {} };
  let plate = null, market = null, shown = false;

  root.innerHTML = '';
  root.append(el('span', 'nail l'), el('span', 'nail r'));
  Object.assign(rows, { title: el('h3'), sub: el('div', 'sub'), want: el('div', 'want'), sell: keyed('btn sell primary', T.UI.sellKey), ends: el('div', 'sell-ends'), brings: el('div', 'sell-ends note wrap'), offer: keyed('btn sell', T.UI.offerCropsKey), onote: el('div', 'sell-ends note'), takes: el('div', 'church-note'), buy: el('div', 'buy'), church: el('div', 'churchbox') });
  root.append(rows.title, rows.sub, rows.want, rows.sell, rows.ends, rows.offer, rows.brings, rows.onote, rows.takes, rows.buy, rows.church);
  rows.sell.addEventListener('click', (e) => { game.sellAll(); if (!keepFocus(e)) release(); });
  rows.offer.addEventListener('click', (e) => { game.offerAll(); if (!keepFocus(e)) release(); });

  // A buy button the coins do not cover looks unavailable but still answers a press: the game says what it costs and what the player has
  const short = (b, off) => { b.classList.toggle('off', off); b.setAttribute('aria-disabled', off ? 'true' : 'false'); };
  const button = (label, handler) => {
    const b = el('button', 'b', label);
    b.addEventListener('click', (e) => { handler(); if (!keepFocus(e)) release(); });
    return b;
  };
  rows.buy.append(el('h4', '', T.UI.marketSeeds));
  for (let c = 1; c <= 5; c++) {
    // the name, and under it how long the crop takes to ripen when nobody waters it (from the rules, so it never changes)
    const row = el('div', 'row'), box2 = el('span', 'nm two'), nm = el('span', 'n1'), pr = el('span', 'pr');
    box2.append(nm, el('small', 'n2', T.UI.ripens(c, CROPS[c].stage)));
    const b1 = button('x1', () => game.buy(0, c, 1)), b5 = button('x5', () => game.buy(0, c, 5));
    row.append(cropIcon(26, 0.6, c, false), box2, pr, b1, b5);
    rows.buy.append(row);
    rows.seeds[c] = { nm, pr, b1, b5 };
  }
  rows.buy.append(el('h4', '', T.UI.marketUpgrades));
  for (const [kind, item, draw, scale] of [['scythe', 0, P.scythe, 0.52], ['can', 2, P.can, 0.55]]) {
    const row = el('div', 'row'), nm = el('span', 'nm'), pr = el('span', 'pr'), b = button('Buy', () => game.buy(1, item, 1));
    row.append(icon(26, 26, (x) => draw(x, 13, 13, scale)), nm, pr, b);
    rows.buy.append(row);
    rows.up[kind] = { nm, pr, b };
  }
  const prow = el('div', 'row'), pnm = el('span', 'nm'), ppr = el('span', 'pr');
  const p1 = button('x1', () => game.buy(2, 0, 1)), p5 = button('x5', () => game.buy(2, 0, 5));
  prow.append(icon(26, 26, (x) => P.plot(x, 13, 13, 0.6)), pnm, ppr, p1, p5);
  rows.buy.append(prow);
  rows.plot = { nm: pnm, pr: ppr, b1: p1, b5: p5, note: el('div', 'sell-ends note wrap') };
  rows.buy.append(rows.plot.note);
  plate = box(root, { kind: 'paper', thick: 3, band: { h: 62, color: OCHRE } });

  // What the living want: now (double), the next two, and a letter from whoever asks.
  function wantBlock(w, sender) {
    const key = `${w.market}:${w.crop}:${w.late}:${w.next}:${sender}:${w.secsLeft <= 10 ? w.secsLeft : Math.floor(w.secsLeft / 5)}`;
    if (cache.want === key) return;
    cache.want = key;
    const wd = rows.want;
    wd.innerHTML = '';
    wd.append(el('div', 'hd', T.UI.marketWant(T.HAMLET_NAMES[w.market] || T.NAMES.market)));
    const r1 = el('div', 'row1'), name = el('div');
    // a want that ends before its crop could ripen from now is not offered as a want: the next one that can be met, and when it starts
    const shown = w.late && w.show ? w.show.crop : w.crop;
    name.append(el('div', 'big', T.crop(shown)), el('div', 'x2', w.late && w.show ? T.UI.doubleComing(w.show.from) : T.UI.doubleNow(w.secsLeft)));
    r1.append(icon(40, 40, (x) => P.crop(x, 20, 21, 1.0, shown, true)), name);
    const nx = el('div', 'nx');
    nx.append(document.createTextNode(`${T.UI.marketNext} `));
    w.next.forEach((c, i) => nx.append(cropIcon(22, 0.5, c, false), document.createTextNode(T.crop(c) + (i ? '' : ', '))));
    const lt = el('div', 'letter', `\u201c${T.letter(sender, shown)}\u201d`);   // the letter is about the crop the slip shows (np28 056: it named the one that had ended)
    lt.append(el('span', 'by', `\u2014 ${T.NAMES.senders[sender]}`));
    lt.style.borderLeftColor = SENDER_COLOUR[sender];
    wd.append(r1, nx, lt);
  }

  // Evernight Castle as it will be (pale) and as it stands (ink up to a madder line), under the church's words.
  function churchBlock(land, offered) {
    const key = `${land.stage}:${offered}`;   // the same offered total always gives the same next step
    if (cache.church === key) return;
    cache.church = key;
    const ch = rows.church;
    ch.innerHTML = '';
    const of = el('div', 'offered');
    of.append(document.createTextNode(T.UI.churchOffered), el('b', '', `${Math.round(offered).toLocaleString('en-US')} ${T.UI.relicsWord}`), el('div', 'crowd', T.UI.churchCrowd));
    const cs = el('div', 'castle'), cv = document.createElement('canvas'), cw = 250, chh = 96;
    const cx = fit(cv, cw, chh), frac = land.stage / land.max, ly = chh - 6 - (chh - 12) * (0.12 + 0.88 * frac);
    cx.save(); P.castle(cx, 6, chh - 6, cw - 12, chh - 12, { col: '#a99c7c', lit: '#a99c7c', seed: 410 }); cx.restore();
    cx.save(); cx.beginPath(); cx.rect(0, ly, cw, chh); cx.clip();
    P.castle(cx, 6, chh - 6, cw - 12, chh - 12, { col: INK, lit: OCHRE, seed: 410, whole: frac }); cx.restore();
    cx.strokeStyle = RED; cx.lineWidth = 2; cx.beginPath(); cx.moveTo(0, ly); cx.lineTo(cw, ly); cx.stroke();
    cs.append(cv, el('div', '', T.UI.churchCastle(land.stage, land.max, land)), el('div', 'togo', T.UI.toNextStep(land.toNext, land)));
    ch.append(of, cs, el('div', 'church-note', T.UI.churchNote));
  }

  // Called a few times a second. Returns false when there is nothing to buy or sell here (the handbill is hidden).
  function update(g, sender, closed) {
    const s = g.sellable();
    root.classList.toggle('hidden', !s || closed);
    if (!s || closed) { shown = false; return false; }
    // a slip that opens starts at its top, with Sell and Offer in view (it was left scrolled down to the seeds)
    if (!shown) { shown = true; root.scrollTop = 0; }
    const isMarket = s.shop === 0, inv = g.farm.inv;
    root.classList.toggle('church', !isMarket);
    if (market !== isMarket) { market = isMarket; restyle(plate, { band: { h: 62, color: isMarket ? OCHRE : VERD } }); }
    set('title', isMarket ? T.UI.marketTitle(g.nearestMarket().i) : T.UI.churchTitle, rows.title);
    set('sub', isMarket ? '' : T.UI.churchSub, rows.sub);
    // the value follows the want as it is now (the slip may stay open while the want ends), and says when the double price is about to end
    const w = g.wantState(), value = isMarket ? g.farm.bagValue(w.crop) : s.value;
    set('sell', isMarket ? T.UI.sellAll(value, s.n, s.weeds, s.crops) : T.UI.offerRelics(value, s.n), rows.sell.txt);
    // the basket: crops for points, at a market or at the church. Under a point of produce it is a quiet line, not a button
    const o = g.offerable();
    set('offer', T.UI.offerCrops(o.points, o.n), rows.offer.txt);
    // what the points of the bag bring: the next rank and its plots, the castle's next step or work
    set('brings', T.UI.bringLine(g.brings(isMarket ? o.points : s.value)), rows.brings);
    rows.offer.disabled = !o.points; rows.offer.classList.toggle('none', !o.points);
    // Nothing here ever appears, vanishes or changes height while the slip is open: both buttons always hold their place (quiet and
    // flat when there is nothing for them), and so do the lines under them (a market's basket note, the double price's end).
    // the work's crop, held and counting double (the castle whole), is said under the button in place of the plain-price note
    const land = g.restoration();
    set('onote', isMarket ? (o.double && land.work ? T.UI.basketDouble(land.work) : T.UI.basketNote(OFFER_DIVISOR)) : '', rows.onote);
    rows.onote.classList.toggle('dim', !(isMarket && o.n));
    rows.onote.classList.toggle('hidden', !isMarket);
    set('takes', T.UI.churchTakes, rows.takes);
    rows.takes.classList.toggle('hidden', isMarket);
    const ending = isMarket && w.secsLeft <= 10 && g.farm.produce(w.crop) > 0;
    set('ends', ending ? T.UI.sellEnds(w.secsLeft) : '', rows.ends);
    rows.ends.classList.toggle('hidden', !isMarket);
    rows.sell.disabled = !s.n; rows.sell.classList.toggle('none', !s.n);
    rows.buy.classList.toggle('hidden', !isMarket);
    rows.church.classList.toggle('hidden', isMarket);
    rows.want.classList.toggle('hidden', !isMarket);
    if (isMarket) {
      wantBlock(w, sender);
      for (let c = 1; c <= 5; c++) {
        const r = rows.seeds[c], price = CROPS[c].seed, [name, cost] = T.UI.buySeed(c, price).split('  ');
        set(`bs${c}`, name, r.nm); set(`bp${c}`, cost, r.pr);
        short(r.b1, inv.coins < price); short(r.b5, inv.coins < price * 5);
      }
      for (const [kind, item] of [['scythe', 0], ['can', 2]]) {
        const r = rows.up[kind], price = g.price(1, item);
        const [uname, ucost] = T.UI.buyUpgrade(kind, kind === 'scythe' ? inv.scythe : inv.can, price).split('  ');
        set(`bu${kind}`, uname, r.nm); set(`bup${kind}`, ucost || '', r.pr);
        r.b.disabled = price === null; short(r.b, price !== null && inv.coins < price);
        r.b.classList.toggle('hidden', price === null);   // the last level has nothing to buy
      }
      const price = g.price(2, 0), maxed = g.boughtPlots() >= 64;
      const [plname, plcost] = (maxed ? T.UI.buyPlot('-') : T.UI.buyPlot(price)).split('  ');
      set('bpl', plname, rows.plot.nm); set('bplp', plcost, rows.plot.pr);
      rows.plot.b1.disabled = maxed; rows.plot.b5.disabled = maxed; short(rows.plot.b1, !maxed && inv.coins < price); short(rows.plot.b5, !maxed && inv.coins < g.cost(2, 0, 5));
      set('bplr', maxed ? '' : T.UI.plotRise(g.cost(2, 0, Math.min(5, F_MAX_BOUGHT - g.boughtPlots())), TILE_STEP), rows.plot.note);
    } else {
      churchBlock(g.restoration(), g.farm.offeredByAll);
    }
    return true;
  }

  // the interface scale changed: the want's pictures and the church's castle are drawn again at the new density
  return { update, redraw: () => { cache.church = null; cache.want = null; } };
}
