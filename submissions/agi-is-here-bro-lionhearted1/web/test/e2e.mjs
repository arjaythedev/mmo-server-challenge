// End-to-end: real clients over the bridge's WebSocket against a real server built with --features cheats and run with DEV_CHEATS=1
// (for /tp, so two players can meet for a duel).  Run: node web/test/e2e.mjs [ws://127.0.0.1:8090/ws]
import { readFileSync } from 'node:fs';
import { oppsNear } from '../game/rules.js';
import { duelLp } from '../game/duellp.js';
import { pitchPhysics, poachParams, PitchSim, PoachSim, KEY_PITCH, KEY_LEFT, KEY_RIGHT } from '../game/sims.js';

globalThis.location = { protocol: 'http:', host: (process.argv[2] || 'ws://127.0.0.1:8090/ws').replace(/^ws:\/\//, '').replace(/\/ws$/, '') };
const { Net, BY, TIRED } = await import('../game/net.js');
const { quote, BUY, SELL } = await import('../game/scam.js');
const cfg = JSON.parse(readFileSync(new URL('../../data/ceo.json', import.meta.url)));
const cityRows = readFileSync(new URL('../../data/city.txt', import.meta.url), 'utf8').split('\n');
const solid = (x, y) => cityRows[Math.min(399, Math.floor(y / 25))][Math.min(399, Math.floor(x / 25))] === '1';
const near = (c, kind) => oppsNear(cfg.opportunities, c.co.oppSeed, c.tick, c.pos.x, c.pos.y, c.hot, 10000, solid).filter(o => o.kind === kind);
const sleep = ms => new Promise(r => setTimeout(r, ms));
let failures = 0;
const check = (ok, what, extra = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${what}${extra ? '  ' + extra : ''}`); if (!ok) failures++; };

class Client {
  constructor(name) {
    this.net = new Net(); this.box = []; this.waiters = []; this.seq = 0;
    for (const t of ['welcome', 'tickEnd', 'company', 'chat', 'gameStart', 'gameResult', 'gameReject', 'duelOffer', 'duelStart', 'duelOpp', 'duelEnd', 'duelDeclined', 'duelTerms', 'inspectCard', 'hotspot', 'reject', 'market', 'candles', 'fills', 'ticker', 'trade', 'board', 'energy'])
      this.net.addEventListener(t, e => this.got(t, e.detail));
    this.net.connect(name);
  }
  got(t, d) {
    if (t === 'tickEnd') { this.pos = d; this.tick = d.tick; return; }
    if (t === 'company') this.co = d;
    if (t === 'hotspot') this.hot = d;
    if (t === 'welcome') this.me = d;
    const w = this.waiters.findIndex(x => x.t.includes(t) && x.f(d));
    if (w >= 0) { const [x] = this.waiters.splice(w, 1); x.got = t; x.res(d); } else this.box.push({ t, d });
  }
  wait(t, f = () => true, ms = 8000) {
    const types = [].concat(t), match = x => types.includes(x.t) && f(x.d);
    const i = this.box.findIndex(match);
    if (i >= 0) { const [x] = this.box.splice(i, 1); return Promise.resolve(Array.isArray(t) ? x : x.d); }
    return new Promise((res, rej) => {
      const x = { t: types, f, res: d => res(Array.isArray(t) ? { t: x.got, d } : d) };
      this.waiters.push(x);
      setTimeout(() => { const k = this.waiters.indexOf(x); if (k >= 0) { this.waiters.splice(k, 1); rej(new Error(`timeout waiting for ${types}`)); } }, ms);
    });
  }
  move(dx, dy) { this.net.move(++this.seq, dx, dy); }
  async walkTo(x, y, near = 20) {
    for (let i = 0; i < 2000; i++) {
      await sleep(50);
      const dx = x - this.pos.x, dy = y - this.pos.y;
      if (Math.hypot(dx, dy) <= near) { this.move(0, 0); await sleep(120); return; }
      if (Math.abs(dx) > near / 2) this.move(Math.sign(dx), 0); else this.move(0, Math.sign(dy));
    }
    throw new Error('walk timed out');
  }
}

/** Walk to the nearest opportunity of `kind` (skipping ids) and claim it; retries when the 30 s window rolls over. */
async function claimKind(c, kind, skip = []) {
  const nearest = () => near(c, kind).filter(o => !skip.includes(o.id))
    .sort((p, q) => Math.hypot(p.x - c.pos.x, p.y - c.pos.y) - Math.hypot(q.x - c.pos.x, q.y - c.pos.y))[0];
  let last;
  for (let attempt = 0; attempt < 3; attempt++) {
    const o = nearest();
    await c.walkTo(o.x, o.y, 20);
    const opp = nearest();
    c.net.claim(opp.id);
    const got = await c.wait(['gameStart', 'gameReject']);
    if (got.t === 'gameStart') return { gs: got.d, opp };
    last = got.d.reason;
    if (![2, 4].includes(last)) break;
  }
  throw new Error(`claim refused, reason ${last}`);
}

async function playPitch(c, gs) {
  const sim = new PitchSim(gs.seed, gs.steps, pitchPhysics(cfg.pitch.physics)), inputs = [];
  let keys = 0;
  while (sim.status === 'playing') {
    let k = KEY_PITCH;
    const lean = sim.wobble + sim.vel * 3;
    if (lean > 1.5) k |= KEY_LEFT; else if (lean < -1.5) k |= KEY_RIGHT;
    if (k !== keys) { keys = k; inputs.push([sim.step, keys]); }
    sim.tick(keys);
  }
  await sleep(sim.step / 60 * 1000 + 200);
  c.net.finish(gs.id, sim.step, inputs);
  return sim;
}

const a = new Client('e2e_alpha'), b = new Client('e2e_beta'), bad = new Client('ShitCorp');
await Promise.all([a.wait('welcome'), b.wait('welcome'), bad.wait('welcome')]);
await Promise.all([a.wait('company'), b.wait('company')]);
await sleep(300);

check(bad.me.name.startsWith('Founder'), 'a banned name is replaced', bad.me.name);
check(a.me.name === 'e2e_alpha' && a.co.rp === 0 && a.co.rank === 0, 'fresh company: 0 LP, rank 0');
const en0 = await a.wait('energy');
check(en0.value === cfg.energy.max && en0.max === cfg.energy.max, 'a fresh company starts with full energy', `${en0.value}/${en0.max}`);

a.net.chat('well fuck that, ok');
const said = await a.wait('chat');
check(said.text === 'well **** that, ok', 'chat is masked', JSON.stringify(said.text));

// pitch: walk to the nearest VC table and play it with a steady hand
const { gs, opp } = await claimKind(a, 0);
check(gs.kind === 0, 'claiming a VC table starts a pitch', `seed ${gs.seed}`);
b.net.claim(opp.id);
const taken = await b.wait('gameReject');
check([2, 3].includes(taken.reason), 'a second claimer is turned away', `reason ${taken.reason}`);
const sim = await playPitch(a, gs);
const res = await a.wait('gameResult');
const want = { lp: cfg.rewards.pitch.lp[0][sim.grade()] * (gs.demoDay && sim.grade() ? gs.demoDay : 1) };
check(res.grade === sim.grade(), 'server replay agrees with the client', `grade ${res.grade}, ${sim.status}`);
check(res.lp === want.lp, 'LP reward from config for rank 0', `${res.lp} LP, cash ${res.cash}`);
const co1 = await a.wait('company');
check(co1.rp === Math.max(0, res.lp) && co1.pitchWon + co1.pitchLost === 1, 'company updated', `rp ${co1.rp}`);

// a tapper: Space in short taps, so the input list needs several messages (> 400 key changes)
{
  const { gs: tg } = await claimKind(a, 0, [opp.id]);
  const sim = new PitchSim(tg.seed, tg.steps, pitchPhysics(cfg.pitch.physics)), inputs = [];
  let keys = 0;
  while (sim.status === 'playing') {
    let k = sim.step % 5 < 1 ? KEY_PITCH : 0;
    const lean = sim.wobble + sim.vel * 3;
    if (lean > 1.5) k |= KEY_LEFT; else if (lean < -1.5) k |= KEY_RIGHT;
    if (k !== keys) { keys = k; inputs.push([sim.step, keys]); }
    sim.tick(keys);
  }
  await sleep(sim.step / 60 * 1000 + 300);
  a.net.finish(tg.id, sim.step, inputs);
  const got = await a.wait(['gameResult', 'gameReject'], () => true, 15000);
  check(got.t === 'gameResult' && got.d.grade === sim.grade() && inputs.length > 400, 'a tapped pitch with a long input list is accepted', `${inputs.length} key changes, ${sim.status}, grade ${got.d.grade}`);
  await a.wait('company');
}

// cheating: finishing a raid instantly is refused
const { gs: rs, opp: raid } = await claimKind(a, 1);
check(rs.kind === 1, 'claiming a rival office starts a raid');
a.net.finish(rs.id, 1200, []);
const cheat = await a.wait('gameReject');
check(cheat.reason === 7, 'a raid finished faster than real time is refused');

// a real (short) raid at another office: whack everything that is not HR for 5 seconds, then walk out
const r2 = await claimKind(a, 1, [raid.id]).then(x => x.gs).catch(e => ({ rejected: e.message }));
if (!r2.rejected) {
  const ps = new PoachSim(r2.seed, r2.steps, poachParams(cfg.poach.sim)), ev = [], inputs = [];
  while (ps.step < 300) { for (let i = 0; i < 9; i++) { const o = ps.cells[i]; if (o && o.role !== 'hr' && o.timer < o.maxTimer - 10) { inputs.push([ps.step, i]); ps.whack(i, ev); } } ps.tick(ev); }
  await sleep(300 / 60 * 1000 + 300);
  a.net.finish(r2.id, ps.step, inputs);
  const pr = await a.wait('gameResult');
  check(pr.interns === ps.interns && pr.devs === ps.devs && pr.lawsuits === 0, 'raid replay agrees with the client', `${pr.interns} interns, ${pr.devs} devs, cash ${pr.cash}, ${pr.lp} LP`);
} else check(false, 'second raid started', r2.rejected);

// duel: meet up, challenge, accept, race
a.net.chat('/tp 5000 5000'); b.net.chat('/tp 5060 5000');
await sleep(400);
a.net.duelInvite(b.me.id, 0);
const offer = await b.wait('duelOffer');
check(offer.from === a.me.id && offer.name === 'e2e_alpha', 'the challenge reaches the other player');
b.net.duelAnswer(offer.from, true, 0);
await Promise.all([a.wait('duelTerms'), b.wait('duelTerms')]);
a.net.duelConfirm(true); b.net.duelConfirm(true);
const [sa, sb] = await Promise.all([a.wait('duelStart'), b.wait('duelStart')]);
check(sa.text === sb.text && sa.text.length > 20 && sa.opp === b.me.id, 'both get the same passage', `${sa.text.length} chars`);
await sleep(sa.countdown * 50 + 200);
const t0 = Date.now(), len = sa.text.length;
for (;;) {
  const s = (Date.now() - t0) / 1000, ca = Math.min(len, Math.floor(s * 14)), cb = Math.floor(s * 8);
  a.net.duelProgress(ca); b.net.duelProgress(cb);
  if (ca >= len) break;
  await sleep(250);
}
const [ea, eb] = await Promise.all([a.wait('duelEnd'), b.wait('duelEnd')]);
check(ea.result === 1 && eb.result === 0, 'the faster typist wins', `+${ea.lp} / ${eb.lp} LP, ${ea.wpm} wpm`);
// each start carries the opponent's LP: what the screens showed must be what was paid
const [aSaw, bSaw] = [duelLp(sb.rp, sa.rp, cfg.rewards.duel), duelLp(sa.rp, sb.rp, cfg.rewards.duel)];
check(ea.lp === aSaw.win && eb.lp === -bSaw.lose, 'LP shown before the duel is what it paid', `shown +${aSaw.win} / -${bSaw.lose}, paid ${ea.lp} / ${eb.lp}`);
const seen = await b.wait('duelOpp', d => d.chars > 0);
check(seen.chars > 0, 'progress is relayed to the opponent');

a.net.inspect(b.me.id);
const card = await a.wait('inspectCard').catch(e => { console.log('a got:', a.box.map(x => x.t + ' ' + JSON.stringify(x.d)).slice(-6)); throw e; });
check(card.name === 'e2e_beta' && card.duelLost === 1, 'inspect shows the other company', `rank ${card.rank}, ${card.rp} LP`);

a.net.duelInvite(b.me.id, 0);
const offer2 = await b.wait('duelOffer');
b.net.duelAnswer(offer2.from, false, 0);
const no = await a.wait('duelDeclined');
check(no.reason === 5, 'a declined challenge is reported');

// HypePad: request/reply (C_CANDLES, C_BOARD), the 1 Hz ticker to everyone, $SCAM trades, energy
{
  const drain = (c, t) => { const n = c.box.filter(x => x.t === t).length; c.box = c.box.filter(x => x.t !== t); return n; };
  for (const c of [a, b]) for (const t of ['market', 'candles', 'fills', 'board', 'ticker']) drain(c, t);
  b.net.candles(0);
  const m0 = await b.wait('market'), pieces = [];
  for (;;) { const k = await b.wait('candles'); pieces.push(k); if (k.flags & 2) break; }
  check(pieces[0].flags & 1 && pieces.every(k => k.candles.length <= 28), 'a candles request gets the pool and the history in pieces', `${pieces.length} pieces`);
  check(drain(a, 'market') + drain(a, 'candles') === 0, 'the history goes to the asker only');
  const pool = { cash: m0.poolCash, tokens: m0.poolTokens, feeBps: m0.feeBps, maxMoveBps: m0.maxMoveBps };
  const co = a.co.cash;
  if (co >= 2) {
    const want = quote(pool, BUY, 2n);
    a.net.trade(1, BUY, 2, 0);
    const t1 = await a.wait('trade');
    check(t1.status === 0 && t1.amountOut === want && t1.cash === co - 2, 'a buy fills at the quoted amount', `${t1.amountOut} units for $2K`);
    a.net.trade(2, BUY, 1, 0);
    const t2 = await a.wait('trade');
    check(t2.req === 2 && t2.status === 1, 'a second trade inside the cooldown is refused', `status ${t2.status}`);
    await sleep(1100);
    drain(b, 'fills');
    b.net.candles(0);
    const f = await b.wait('fills', d => d.fills.some(x => x.side === BUY), 3000).catch(() => null);
    check(!!f, 'the next history request shows the fill');
    a.net.trade(3, SELL, t1.tokens, 0);
    const t3 = await a.wait('trade');
    check(t3.status === 0 && t3.tokens === 0n && t3.amountOut <= 2, 'selling it all back never makes a profit', `got $${t3.amountOut}K back`);
  } else {
    a.net.trade(1, BUY, co + 1, 0);
    const t1 = await a.wait('trade');
    check(t1.status === 3, 'a buy without the cash is refused');
  }
  drain(b, 'ticker');
  await sleep(3000);
  const ticks = drain(b, 'ticker');
  check(ticks >= 2 && ticks <= 4, 'every player gets the price ticker about once a second', `${ticks} in 3 s`);

  b.net.board(BY.lp);
  const bd = await b.wait('board');
  const sorted = bd.top.every((r, i) => !i || bd.top[i - 1].rp >= r.rp);
  check(bd.online >= 3 && bd.me.id === b.me.id && bd.pos >= 1 && sorted, 'the TOP board ranks online players and shows your row', `${bd.top.length} rows, you #${bd.pos}`);

  a.net.chat('/energy 0');
  await a.wait('energy', d => d.value === 0);
  let tired;
  for (let k = 0; k < 3; k++) {   // a spot can be taken or out of reach by the time we arrive: try the next one
    const byDist = () => near(a, 0).sort((p, q) => Math.hypot(p.x - a.pos.x, p.y - a.pos.y) - Math.hypot(q.x - a.pos.x, q.y - a.pos.y));
    const o = byDist()[0];
    await a.walkTo(o.x, o.y, 20);
    a.net.claim(byDist()[0].id);
    tired = await a.wait(['gameReject', 'gameStart']);
    if (tired.t !== 'gameReject' || tired.d.reason === TIRED) break;
  }
  check(tired.t === 'gameReject' && tired.d.reason === TIRED, 'a pitch without the energy is refused as tired', `${tired.t} ${tired.d.reason ?? ''}`);
}

for (const c of [a, b, bad]) c.net.close();
console.log(failures ? `\n${failures} FAILED` : '\nall end-to-end checks passed');
process.exit(failures ? 1 : 0);
