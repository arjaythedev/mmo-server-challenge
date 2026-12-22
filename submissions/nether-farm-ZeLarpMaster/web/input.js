// Mouse, keyboard and touch, turned into intentions: it writes `game.intent` (what is held and where to walk) and
// calls the game's methods (select a tool, act ahead, sell). It decides nothing about the rules.
//
//   Move      WASD / arrows, or the stick on a touch screen, E (the goal), G and B (a market), the minimap. A click on the world never walks.
//   Swing     Space (takes the scythe), or hold the mouse with the scythe in hand
//   A press   one action: one tile, or one pattern (the phone's button with the scythe and ripe crops in reach: all of them in turn). Holding F, the action button or the mouse repeats about 3 a second, one kind of action only
//   Tools     1 scythe, 2 seeds, 3 can (Q or a second 2: the next seed). Seeds and can: click or drag on a tile in reach, or hold F
//             (F does what the goal line says when its tile is in reach, else it uses the hand on the tile ahead)
//   Grace     the can uses grace when it has some; V switches that off, Shift inverts it for one action
//   Porter    T sells the crops of the bag where you stand, for half the base price
//   Others    E walk to the goal, G sell (or offer) here, B the market with the keyboard (Tab, Enter), Escape closes it, M sound
import { TOOL, SAFE_SHOP_REACH } from './farm.js';
import { HAMLET_NAMES, UI, CHAT_TEXT } from './texts.js';
import { tileOf } from './farm.js';
import { helpKeyPasses, wheelGoesTo } from './panels.js';

const MOVE_KEYS = ['w', 'a', 's', 'd', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright'];

// opts: { game, canvas, view (toWorld, zoomBy), hud (focusShop), sound ({unlock, toggleMute}), els: { stick, action } }
export function initInput({ game, canvas, view, hud, sound, els, chat, speak }) {
  const keys = new Set();
  const it = game.intent;
  let pointer = null;               // while the mouse is down: the last pointer position

  const syncDir = () => {
    let dx = 0, dy = 0;
    if (keys.has('w') || keys.has('arrowup')) dy -= 1;
    if (keys.has('s') || keys.has('arrowdown')) dy += 1;
    if (keys.has('a') || keys.has('arrowleft')) dx -= 1;
    if (keys.has('d') || keys.has('arrowright')) dx += 1;
    it.dir = stick[0] || stick[1] ? stick : [dx, dy];
    // taking the keys (or the stick) ends a walk to a place at once, not at the next frame: a short tap would miss it
    if (it.dir[0] || it.dir[1]) { it.target = null; game.pending = null; }
  };
  let stick = [0, 0];

  // G, O and B away from a market walk to the nearest one, the way E walks to the goal, and say which hamlet it is.
  // `sell`: G sells when the walk ends. The slip opens within the same distance, so beside a market this is never a walk.
  // `mode`: 'sell' (G) sells there, 'offer' (O) offers the crops there, anything else only walks (B).
  const toMarket = (mode) => {
    const m = game.shopPlace(mode), me = game.me, d = m.d;
    if (d <= SAFE_SHOP_REACH) return false;
    const k = (d - SAFE_SHOP_REACH * 0.6) / d;
    // at the church a bag of relics and keys is sold (SELL shop 1); crops are offered
    game.pending = mode === 'sell' || (mode === 'offer' && m.kind === 'church' && !game.farm.produceCount()) ? { at: game.now, shop: 0 } : mode === 'offer' ? { at: game.now, shop: 2 } : null;
    game.goalWalk = null;
    it.target = { x: me.x + (m.x - me.x) * k, y: me.y + (m.y - me.y) * k };
    hud.notice(m.kind === 'church' ? UI.castleToChurch : UI.walkingTo(HAMLET_NAMES[m.i]), 'walkto');
    return true;
  };

  const typing = () => {
    const a = document.activeElement;
    if (!a) return false;
    if (a.tagName === 'INPUT') return true;
    return hud.shopFocused() && a.closest && !!a.closest('#shop');
  };

  window.addEventListener('keydown', (e) => {
    sound.unlock();
    if (!game.me.welcomed) return;
    const k = e.key.toLowerCase();
    if (k === 'escape') { hud.closeShop(); return; }
    if (hud.helpIsOpen() && !helpKeyPasses(k)) return;   // the help page is on top: nothing underneath acts
    // a button of the market's slip has the focus (B, or a Tab): G and O still sell and offer, the way the slip's buttons do
    if (typing()) {
      if ((k === 'g' || k === 'o') && !e.repeat && hud.shopFocused() && document.activeElement.tagName !== 'INPUT') { e.preventDefault(); if (k === 'g') game.sellAll(); else game.offerAll(); }
      return;
    }
    it.invertGrace = e.shiftKey;
    if (MOVE_KEYS.includes(k)) { e.preventDefault(); keys.add(k); syncDir(); return; }
    if (e.repeat) { if (k === ' ' || k === 'f') e.preventDefault(); return; }
    if (k === ' ') { e.preventDefault(); it.swing = true; game.pressSwing(); return; }
    if (k === 'f') { e.preventDefault(); it.actAhead = true; game.pressAct(); return; }
    if (k === '1') game.selectTool(TOOL.SCYTHE);
    else if (k === '2') game.selectTool(TOOL.SEEDS);
    else if (k === '3') game.selectTool(TOOL.CAN);
    else if (k === 'q') game.cycleSeed();
    else if (k === 'v') { game.useGrace = !game.useGrace; game.emit('tool', { tool: game.tool, by: 'grace' }); }
    else if (k === 'e') game.pressGoalWalk();
    else if (k === 'g') { if (!game.sellable() && toMarket('sell')) return; game.sellAll(); }
    else if (k === 't') game.porterSell();
    else if (k === 'o') { if (!game.offerable() && toMarket('offer')) return; game.offerAll(); }
    else if (k === 'b') { if (!game.sellable() && toMarket('')) return; hud.focusShop(); }
    else if (k === 'm') sound.toggleMute();
    else if (k === 'enter' && speak) { e.preventDefault(); speak.open(); }
  });
  window.addEventListener('keyup', (e) => {
    const k = e.key.toLowerCase();
    it.invertGrace = e.shiftKey;
    if (MOVE_KEYS.includes(k)) { keys.delete(k); syncDir(); }
    else if (k === ' ') { it.swing = false; it.swingTile = null; }
    else if (k === 'f') { it.actAhead = false; game.releaseAct(); }
  });
  window.addEventListener('blur', () => { keys.clear(); stick = [0, 0]; it.dir = [0, 0]; it.swing = false; it.swingTile = null; it.actAhead = false; game.releaseAct(); game.releaseTile(); pointer = null; });

  // ---- the mouse (and a finger on the world)
  const point = (e) => view.toWorld(e.offsetX, e.offsetY);
  canvas.addEventListener('pointerdown', (e) => {
    sound.unlock();
    if (!game.me.welcomed) return;
    try { canvas.setPointerCapture(e.pointerId); } catch (err) { /* a synthetic pointer */ }
    pointer = [e.offsetX, e.offsetY];
    const [wx, wy] = point(e);
    const said = chat && chat.slipAt(e.offsetX, e.offsetY);   // a tap on a slip of paper over a head mutes who wrote it
    if (said) { hud.notice(CHAT_TEXT.muted(chat.mute(said))); return; }
    // a click or a tap on the porter sells to him, as T does: on his figure only, and a tile of the field under the finger wins (np29 040-042)
    if (view.porterAt && view.porterAt(wx, wy) && !game.isFieldTile(tileOf(wx), tileOf(wy))) { game.porterSell(); return; }
    if (hud.tapPlace(wx, wy) || hud.slipTapOut()) return;   // a tap on the ground closes a phone's slip; a tap on its stall opens it again
    // One rule: a click on a tile within reach uses what is in hand on it; a click farther away never walks (the view would
    // move under the next click): it frames the tile and says "Out of reach".
    const tx = tileOf(wx), ty = tileOf(wy);
    if (game.clickTile(tx, ty) !== 'near') return;
    // The tool in hand, on the tile clicked. A press is one action; only holding repeats (game.runHeld).
    if (game.tool === TOOL.SCYTHE || !game.farm.active) { if (game.swingAt(tx, ty) !== 'unripe') it.swing = true; return; }
    game.pressTile(tx, ty);
  });
  canvas.addEventListener('pointermove', (e) => {
    view.setPointer(e.pointerType === 'touch' ? null : e.offsetX, e.offsetY);   // a finger leaves no pointer behind: the round button acts ahead
    if (!pointer) return;
    pointer = [e.offsetX, e.offsetY];
    const [wx, wy] = point(e);
    if (it.actTile) it.actTile = [tileOf(wx), tileOf(wy)];
    if (it.swing && it.swingTile) it.swingTile = [tileOf(wx), tileOf(wy)];
  });
  const release = () => {
    pointer = null;
    it.swing = keys.has(' '); it.swingTile = null;
    game.releaseTile();
  };
  canvas.addEventListener('pointerup', release);
  canvas.addEventListener('pointercancel', release);
  canvas.addEventListener('pointerleave', () => view.setPointer(null));
  // The wheel zooms the map, except while a slip that has more to read is open: then it scrolls the slip, wherever the pointer is (np31 027, 062)
  canvas.addEventListener('wheel', (e) => { e.preventDefault(); if (wheelGoesTo({ slipOpen: hud.slipOpen(), scrollable: hud.slipScrollable() }) === 'slip') hud.scrollSlip(e.deltaY); else view.zoomBy(Math.exp(-e.deltaY * 0.0012)); }, { passive: false });
  canvas.addEventListener('contextmenu', (e) => e.preventDefault());

  // ---- touch: the stick and the one action button
  if (els.stick) {
    const pad = els.stick, knob = pad.querySelector('i');
    const move = (e) => {
      const r = pad.getBoundingClientRect(), R = r.width / 2;
      const dx = e.clientX - (r.left + R), dy = e.clientY - (r.top + R), l = Math.hypot(dx, dy), m = Math.min(l, R * 0.6);
      knob.style.transform = `translate(${l ? (dx / l) * m : 0}px, ${l ? (dy / l) * m : 0}px)`;
      stick = l > R * 0.18 ? [dx / l, dy / l] : [0, 0];
      syncDir();
    };
    const end = () => { stick = [0, 0]; knob.style.transform = ''; syncDir(); };
    pad.addEventListener('pointerdown', (e) => { sound.unlock(); game.stopWalk(); try { pad.setPointerCapture(e.pointerId); } catch (err) { /* synthetic */ } move(e); });
    pad.addEventListener('pointermove', (e) => { if (e.buttons || e.pointerType === 'touch') move(e); });
    pad.addEventListener('pointerup', end); pad.addEventListener('pointercancel', end);
  }
  if (els.action) {
    const b = els.action;
    b.addEventListener('pointerdown', (e) => {
      sound.unlock(); e.preventDefault();
      try { b.setPointerCapture(e.pointerId); } catch (err) { /* synthetic */ }
      hud.closeSeedList();
      if (game.pressReap()) return;     // the scythe with ripe crops in reach: one press reaps them all in turn, another stops it
      it.actAhead = true;
      // every press does something visible or says why not: when it did nothing and no refusal was put up, one line says so
      const told = hud.noticeCount();
      const done = game.pressAct();       // takes the tool the goal's action needs, like F; the Swing button is the scythe's
      if (!done && hud.noticeCount() === told) hud.notice(UI.pressNothing(game.tool));
    });
    const up = () => { it.swing = keys.has(' '); it.actAhead = keys.has('f'); if (!it.actAhead) game.releaseAct(); };
    b.addEventListener('pointerup', up); b.addEventListener('pointercancel', up);
  }
}
