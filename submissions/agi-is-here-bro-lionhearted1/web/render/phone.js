// Phone layout. On a touch screen (or a narrow screen without hover) <html> gets the class "phone": the HUD shrinks to
// the essentials, the rest moves behind one menu button, and touch controls appear (a joystick bottom-left, buttons
// bottom-right for what you can do where you stand). Everything here is scoped to html.phone, so desktop is unchanged.
//   installPhone(app)   app.phone.on: the layout is active; app.joy is fed by the joystick ({ dx, dy } in px)
const CSS = `
html.phone .hc-bar{left:calc(6px + env(safe-area-inset-left));top:calc(6px + env(safe-area-inset-top));gap:6px;max-width:calc(100% - 140px)}
html.phone .hc-me{padding:2px 8px 2px 4px;gap:6px;min-height:44px;box-sizing:border-box}
html.phone .hc-me .mid{min-width:0} html.phone .hc-me .nm{white-space:nowrap;overflow:hidden;max-width:38vw} html.phone .hc-me .nm .t,html.phone .hc-me .xp{display:none}
html.phone .hc-me .res{padding-left:6px} html.phone .hc-me .res>div:not(:first-child){display:none}
html.phone #game-menu,html.phone .hc-padbtn,html.phone #prompt{display:none!important}
html.phone #mini:not(.full){width:96px;height:96px;right:calc(6px + env(safe-area-inset-right));top:calc(6px + env(safe-area-inset-top))}
html.phone #maptag:not(.full){display:none}
html.phone #maptag.full{top:calc(10px + env(safe-area-inset-top));min-height:44px;font-size:16px}
html.phone #ping:not(.in-minigame){right:calc(6px + env(safe-area-inset-right));top:calc(106px + env(safe-area-inset-top))}
html.phone .cc{left:calc(6px + env(safe-area-inset-left));right:auto;top:calc(58px + env(safe-area-inset-top));width:min(62vw,320px)}
html.phone .cc:not(.on) .cc-log{max-height:58px;background:none;border-color:transparent;pointer-events:none}
html.phone .cc:not(.on) .cc-m.old{display:none}
html.phone .cc.on{left:6px;right:6px;width:auto;z-index:45} html.phone .cc.on .cc-log{max-height:30vh}
html.phone .cc-in{height:44px;font-size:16px} html.phone .cc-send{height:44px;min-width:64px}
html.phone .cc-typing{display:none!important}
html.phone .cc-hint{display:inline-block;padding:2px 6px;background:rgba(38,43,68,.75)}
html.phone .cc.on .cc-hint{display:none}
.ph-chatx{display:none} html.phone .cc.on .ph-chatx{display:block;width:44px;height:44px;flex:none;background:#e84537;border:2px solid #3f2631;color:#fff;font:16px KenneyMini;cursor:pointer}
html.phone .emb{display:none!important} html.phone.ph-emotes .emb:not([style*="none"]){display:flex!important}
html.phone .emb{flex-wrap:wrap;justify-content:center;width:min(calc(100vw - 24px),480px);box-sizing:border-box;bottom:calc(84px + env(safe-area-inset-bottom));z-index:31}
html.phone .emb button{width:44px;height:44px} html.phone .emb button i{left:6px;top:6px} html.phone .emb button b{display:none}
html.phone .hc-pad{left:0;right:0;top:0;bottom:0;width:100%;height:100%;border-width:14px;border-image-width:14px;transform:translateY(105%);z-index:46;
  padding:env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left)}
html.phone .hc-pad.open{transform:none} html.phone .hc-pad .cam{display:none}
html.phone .hc-status{height:44px;margin:0 0 4px} html.phone .hc-status .ab{display:none}
html.phone .hc-status .x{display:grid;place-items:center;min-width:120px;white-space:nowrap;height:40px;background:#e84537;border:2px solid #3f2631;color:#fff;font:16px KenneyMini}
html.phone .hc-status .x::after{content:' CLOSE'} html.phone .hc-tabs{margin:0 0 6px;overflow-x:auto} html.phone .hc-tab{height:44px;min-width:64px}
html.phone .hc-body{margin:0} html.phone .hc-btn{min-height:40px}
.ph{display:none} html.phone .ph{display:block}
.ph-btn{position:fixed;z-index:30;min-width:48px;height:48px;padding:0 10px;font:16px KenneyMini,monospace;color:#fdbe53;background:#262b44;border:2px solid #3f2631;
  box-shadow:inset 0 0 0 2px #52607c,0 3px 0 rgba(0,0,0,.35);touch-action:manipulation;user-select:none;-webkit-user-select:none;-webkit-tap-highlight-color:transparent;cursor:pointer}
.ph-btn:active,.ph-btn.on{transform:translateY(2px);box-shadow:inset 0 0 0 2px #fdbe53}
.ph-menu{top:calc(6px + env(safe-area-inset-top));right:calc(108px + env(safe-area-inset-right));font-size:24px;line-height:1}
.ph-joy{position:fixed;z-index:30;left:calc(18px + env(safe-area-inset-left));bottom:calc(18px + env(safe-area-inset-bottom));width:124px;height:124px;border-radius:50%;
  background:rgba(38,43,68,.45);border:3px solid rgba(63,38,49,.8);box-shadow:inset 0 0 0 3px rgba(82,96,124,.7);touch-action:none}
.ph-joy i{position:absolute;left:50%;top:50%;width:52px;height:52px;margin:-26px;border-radius:50%;background:#52607c;border:3px solid #3f2631;box-shadow:inset 0 -5px 0 #3d5782,inset 0 0 0 2px #8b9bb4}
.ph-act{position:fixed;z-index:30;right:calc(14px + env(safe-area-inset-right));bottom:calc(16px + env(safe-area-inset-bottom));display:none;flex-direction:column;align-items:flex-end;gap:8px}
html.phone .ph-act{display:flex} .ph-act .ph-btn{position:static} .ph-act .row{display:flex;gap:8px}
.ph-act [data-ph=use]{height:56px;min-width:120px;background:#479f4a;color:#fff;box-shadow:inset 0 -4px 0 #3d5782;animation:pr-bob 1.2s ease-in-out infinite}
.ph-act [data-ph=who]{background:#3d5782;color:#fff;max-width:56vw;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ph-act .ph-chat{position:relative} .ph-act .ph-chat.new::after{content:'';position:absolute;right:-4px;top:-4px;width:10px;height:10px;background:#e84537;border:2px solid #3f2631}
.ph-sheet{position:fixed;inset:0;z-index:47;display:none;align-items:flex-end;justify-content:center;background:rgba(20,22,40,.6)}
.ph-sheet.open{display:flex}
.ph-sheet .in{display:grid;grid-template-columns:1fr 1fr;gap:8px;width:min(480px,100%);box-sizing:border-box;padding:12px 12px calc(12px + env(safe-area-inset-bottom));
  background:#262b44;border:3px solid #3f2631;box-shadow:inset 0 0 0 2px #52607c}
.ph-sheet h3{grid-column:1/-1;margin:0;font:16px KenneyMini;color:#fdbe53;font-weight:normal}
.ph-sheet .ph-btn{position:static;height:52px;width:100%;color:#fff;background:#3d5782} .ph-sheet [data-ph=close]{grid-column:1/-1;background:#4a5773}
.ph-rot{position:fixed;left:50%;bottom:calc(150px + env(safe-area-inset-bottom));transform:translateX(-50%);z-index:29;padding:6px 10px;font:16px KenneyPixel;color:#fff;
  background:rgba(38,43,68,.9);border:2px solid #3f2631;white-space:nowrap;pointer-events:none;transition:opacity .6s;opacity:0}
html.phone .ph-rot.show{opacity:1}
html.phone .hq-bar{left:0!important;right:0;bottom:0!important;transform:none!important;box-sizing:border-box;padding:4px calc(4px + env(safe-area-inset-right)) calc(4px + env(safe-area-inset-bottom)) calc(4px + env(safe-area-inset-left));
  gap:4px!important;background:rgba(29,43,58,.92);border-top:2px solid #3f2631}
html.phone .hq-bar>*{flex:1 1 100%;min-width:0} html.phone .hq-bar .hc-btn{min-height:44px;padding:0 6px;font-size:14px;line-height:14px}
html.phone .hq-traywrap .hq-arrow{display:none} html.phone .hq-tray{max-width:none;width:100%;box-sizing:border-box;-webkit-overflow-scrolling:touch}
html.phone .hq-card{width:72px;line-height:12px;font-size:14px} html.phone .hq-card img{width:36px;height:36px} html.phone .hq-card .fx{display:none}
html.phone .hq-bar>div:not(.hq-traywrap){display:grid!important;grid-template-columns:repeat(3,1fr);gap:4px!important}
html.phone .hq-bar>div:not(.hq-traywrap)>.hc-mini{grid-column:1/-1;text-align:center}
html.phone .hq-bar>span.hc-mini{font-size:14px;line-height:15px;text-align:center;padding:2px 6px!important}
html.phone .hq-card{min-height:44px}
html.phone .hc-scam button:not(.hc-chart button),html.phone .hc-scam .hc-amt{min-height:40px} html.phone .hc-scam .tfs{flex-wrap:wrap}
@media (max-width:620px){html.phone .hc-scam{display:flex;flex-direction:column;height:auto;min-height:0}
  html.phone .hc-scam .top{flex-wrap:wrap} html.phone .hc-scam .tfw{margin-left:0;align-items:flex-start;width:100%} html.phone .hc-scam .tfs{margin-left:0;width:100%} html.phone .hc-scam .tfs .hc-tab{flex:1}
  html.phone .hc-scam .hc-chart{flex:none;height:220px} html.phone .hc-scam .tk{order:1} html.phone .hc-scam .book{order:2}}
@media (orientation:landscape){html.phone .hc-pad .hc-status{position:absolute;top:2px;right:2px;margin:0;height:auto;z-index:2} html.phone .hc-pad .hc-status>span:not(:last-child){display:none}
  html.phone .hc-pad .hc-tabs{margin-right:130px} html.phone .hc-pad .hc-status .x{height:44px} html.phone .hq-bar>div:not(.hq-traywrap){flex:1 1 0;grid-template-columns:repeat(5,1fr)} html.phone .hq-bar>div:not(.hq-traywrap)>.hc-mini{display:none}
  html.phone .hq-bar>.hc-btn{flex:0 0 auto} html.phone .hq-bar>span.hc-mini{order:9;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  html.phone .hq-card{width:auto;flex-direction:row;gap:4px;padding:2px 6px;text-align:left} html.phone .hq-card img{width:32px;height:32px} html.phone .hq-card .l{font-size:13px} html.phone .ph-joy{width:112px;height:112px} html.phone .cc:not(.on) .cc-log{max-height:40px}}
`;
const PHONE_Q = '(pointer:coarse), (max-width:899px) and (hover:none)';

export function installPhone(app) {
  const st = document.createElement('style'); st.textContent = CSS; document.head.appendChild(st);
  const mk = (tag, cls, html = '') => { const e = document.createElement(tag); e.className = cls; e.innerHTML = html; return e; };
  const menuBtn = mk('button', 'ph ph-btn ph-menu', '&#9776;'); menuBtn.setAttribute('aria-label', 'Menu');
  const joy = mk('div', 'ph ph-joy', '<i></i>'), knob = joy.firstChild;
  const act = mk('div', 'ph-act', `<button class="ph-btn" data-ph="use"></button><button class="ph-btn" data-ph="who"></button>
    <div class="row"><button class="ph-btn" data-ph="emote">MEME</button><button class="ph-btn ph-chat" data-ph="chat">CHAT</button></div>`);
  const use = act.querySelector('[data-ph=use]'), who = act.querySelector('[data-ph=who]'), chatBtn = act.querySelector('[data-ph=chat]');
  const sheet = mk('div', 'ph-sheet', `<div class="in"><h3>MENU</h3>
    <button class="ph-btn" data-ph="pad">HYPEPAD</button><button class="ph-btn" data-ph="map">CITY MAP</button>
    <button class="ph-btn" data-ph="me">MY PROFILE</button><button class="ph-btn" data-ph="memes">EDIT MEMES</button>
    <button class="ph-btn" data-ph="game">GAME MENU</button><button class="ph-btn" data-ph="chatlog">CHAT LOG</button>
    <button class="ph-btn" data-ph="close">CLOSE</button></div>`);
  const rot = mk('div', 'ph-rot', 'Turn your phone sideways for the best view');
  const chatX = mk('button', 'ph-chatx', 'X'); chatX.setAttribute('aria-label', 'Close chat');
  app.chat.el.querySelector('.cc-row').appendChild(chatX);
  document.body.append(menuBtn, joy, act, sheet, rot);
  const hint = app.chat.el.querySelector('.cc-hint'), deskHint = hint.textContent;
  const keep = new Set([menuBtn, joy, act]);
  const phone = { on: false };
  app.phone = phone;

  const apply = () => {
    phone.on = matchMedia(PHONE_Q).matches;
    document.documentElement.classList.toggle('phone', phone.on);
    hint.textContent = phone.on ? 'Tap to chat with nearby players' : deskHint;
    if (!phone.on) { closeSheet(); document.documentElement.classList.remove('ph-emotes'); stick(null); }
    if (phone.on && innerHeight > innerWidth && !phone.rotShown) { phone.rotShown = true; rot.classList.add('show'); setTimeout(() => rot.classList.remove('show'), 5000); }
  };
  const tap = (el, f) => el.addEventListener('click', e => { e.preventDefault(); f(); });

  // joystick: the knob follows the finger (clamped to the ring); app.steer() turns the offset into a direction
  let jid = null;
  const stick = (dx, dy) => {
    if (dx === null) { jid = null; app.joy = null; knob.style.transform = ''; return; }
    const r = joy.clientWidth / 2 - 10, d = Math.hypot(dx, dy), k = d > r ? r / d : 1;
    app.joy = { dx, dy }; knob.style.transform = `translate(${dx * k}px,${dy * k}px)`;
  };
  const centre = () => { const b = joy.getBoundingClientRect(); return [b.left + b.width / 2, b.top + b.height / 2]; };
  joy.addEventListener('pointerdown', e => { e.preventDefault(); jid = e.pointerId; try { joy.setPointerCapture(jid); } catch (_) {} app.chat.close(); const [x, y] = centre(); stick(e.clientX - x, e.clientY - y); });
  joy.addEventListener('pointermove', e => { if (e.pointerId !== jid) return; const [x, y] = centre(); stick(e.clientX - x, e.clientY - y); });
  for (const t of ['pointerup', 'pointercancel', 'lostpointercapture']) joy.addEventListener(t, e => { if (e.pointerId === jid) stick(null); });

  // context buttons
  const nearPlayer = () => {
    const r2 = 48 * 48; let best = null, bd = r2;
    for (const e of app.ents.values()) { if (!e.name) continue; const d = (e.x - app.me.x) ** 2 + (e.y - app.me.y) ** 2; if (d < bd) { bd = d; best = e; } }
    return best;
  };
  tap(use, () => app.claimNearest());
  tap(who, () => { if (phone.who) app.inspect(phone.who); });
  tap(act.querySelector('[data-ph=emote]'), () => document.documentElement.classList.toggle('ph-emotes'));
  tap(chatBtn, () => { chatBtn.classList.remove('new'); document.documentElement.classList.remove('ph-emotes'); app.chat.open(); });
  tap(chatX, () => app.chat.close());
  app.emotes.addEventListener('emote', () => document.documentElement.classList.remove('ph-emotes'));
  app.chat.addEventListener('message', () => { if (phone.on && !app.chat.el.classList.contains('on')) chatBtn.classList.add('new'); });
  hint.addEventListener('click', () => phone.on && app.chat.open());

  // the menu: everything that is not needed every second
  const closeSheet = () => sheet.classList.remove('open');
  tap(menuBtn, () => { app.keys.clear(); sheet.classList.add('open'); });
  sheet.addEventListener('click', e => {
    const b = e.target.closest('[data-ph]'); if (!b && e.target !== sheet) return;
    closeSheet();
    const k = b?.dataset.ph;
    if (k === 'pad') app.hud.open();
    if (k === 'map' && !app.full) app.toggleMap();
    if (k === 'me') app.inspect(app.me.id);
    if (k === 'memes') app.emotes.openPicker();
    if (k === 'game') app.menu();
    if (k === 'chatlog') app.hud.open('chat');
  });

  const frame = () => {
    requestAnimationFrame(frame);
    if (!phone.on) return;
    const city = app.hud.bar.style.display !== 'none' && !app.onTitle && app.me.id && !app.busy();
    for (const e of keep) e.style.display = city ? '' : 'none';
    if (!city) { if (jid !== null) stick(null); return; }
    const o = !app.ride && app.nearestOpp?.();
    use.style.display = o ? '' : 'none';
    if (o) use.textContent = o.kind ? 'RAID' : 'PITCH';
    const p = nearPlayer(); phone.who = p?.id;
    who.style.display = p ? '' : 'none';
    if (p && who.dataset.id !== String(p.id)) { who.dataset.id = p.id; who.textContent = p.name; }
  };
  matchMedia(PHONE_Q).addEventListener('change', apply);
  addEventListener('resize', apply);
  apply(); requestAnimationFrame(frame);
  return phone;
}
