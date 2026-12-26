// How-to-play modal for each game. Each page plays a short looping clip of real play (assets/tutorial/<clip>.mp4,
// recorded from the game itself) with Back / Next / Got it, and a "Don't show again" box saved per game in
// localStorage ('tut:<game>'). Pages slide between clips; a clip that cannot load falls back to the page's small
// animated pixel scene. Swipe the clip on touch screens, or tap the dots to jump.
//   await showTutorial(ui, 'pitch' | 'poach' | 'duel' | 'welcome', { force })   resolves true if it was shown, false if skipped
//   helpButton(ui, 'pitch', { parent, style }) -> a small "?" button that opens that game's tutorial (force: true)
//   tutorialSeen('duel'), resetTutorials()
//   preloadTutorials(onProgress?)   fetches every clip once (the start screen waits for it); onProgress(0..1)
// Keys while open: Enter or Right = next / got it, Left = back, Esc = close. Keys never reach the game behind it.
// Honours the game's Reduce motion setting (and the OS one): pages then cross-fade instead of sliding.

const CSS = `
.tut .ui-panel.tut-panel{width:min(452px,calc(100vw - 24px));min-width:0;box-sizing:border-box}
.tut .ui-panel.tut-panel h3{display:flex;align-items:center;gap:8px}
.tut .tut-count{margin-left:auto;color:#8b9bb4}
.tut .tut-film{position:relative;width:100%;aspect-ratio:16/9;margin:2px 0 12px;background:#1d2b3a;border:3px solid #3f2631;box-sizing:border-box;overflow:hidden;
  box-shadow:0 4px 0 rgba(20,22,40,.55),inset 0 0 0 2px #4a5773;touch-action:pan-y;user-select:none}
.tut .tut-shot{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;transition:transform .34s cubic-bezier(.2,.8,.2,1),opacity .34s ease}
.tut .tut-shot.from-r{transform:translateX(22%);opacity:0} .tut .tut-shot.from-l{transform:translateX(-22%);opacity:0}
.tut .tut-shot.to-l{transform:translateX(-22%);opacity:0} .tut .tut-shot.to-r{transform:translateX(22%);opacity:0}
.tut .tut-shot.fade{transform:none} .tut .tut-shot .tut-stage{margin:0}
.tut .tut-shot img,.tut .tut-shot video{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;display:block}
.tut .tut-shot video{opacity:0;transition:opacity .25s ease} .tut .tut-shot video.ready{opacity:1}
.tut .tut-loop{position:absolute;left:0;bottom:0;height:3px;width:100%;background:#fdbe53;transform-origin:0 50%;transform:scaleX(0);box-shadow:0 -1px 0 #3f2631;z-index:2;pointer-events:none}
.tut .tut-txt{transition:opacity .22s ease,transform .22s ease} .tut .tut-txt.swap{opacity:0;transform:translateY(4px)}
.tut .tut-dots i{cursor:pointer;transition:width .2s ease,background-color .2s ease} .tut .tut-dots i.on{width:20px}
.tut .tut-dots i:hover:not(.on){background:#52607c}
.tut.calm .tut-shot,.tut.calm .tut-txt,.tut.calm .tut-dots i{transition-property:opacity}
.tut .tut-stage{position:relative;width:288px;height:120px;margin:2px auto 10px;background:#4a5773;border:3px solid #3f2631;overflow:hidden;image-rendering:pixelated;box-shadow:inset 0 -24px 0 #5a6988}
.tut .tut-txt{color:#e9d4d0;line-height:18px;min-height:72px}
.tut .tut-txt b{color:#fdbe53;font-weight:normal}
.tut .tut-nav{display:flex;align-items:center;gap:8px;margin-top:10px}
.tut .tut-dots{flex:1;display:flex;gap:5px}
.tut .tut-dots i{width:8px;height:8px;background:#4a5773;border:2px solid #3f2631} .tut .tut-dots i.on{background:#fdbe53}
.tut label.tut-skip{display:flex;align-items:center;gap:6px;color:#8b9bb4;cursor:pointer;margin-top:10px;font:16px KenneyMini,monospace}
.tut label.tut-skip input{appearance:none;width:14px;height:14px;margin:0;border:2px solid #3f2631;background:#262b44;box-shadow:inset 0 0 0 2px #52607c;cursor:pointer}
.tut label.tut-skip input:checked{background:#84c669;box-shadow:inset 0 0 0 2px #262b44}
.tut .ab{position:absolute;display:block}
.tut .key{position:absolute;min-width:22px;height:22px;padding:0 5px;box-sizing:border-box;background:#e9d4d0;border:2px solid #3f2631;box-shadow:inset 0 -4px 0 #c0cbdc;
  font:16px/16px KenneyMini,monospace;color:#3f2631;text-align:center}
.tut .key.hit{animation:tutHit 1s steps(1) infinite} .tut .key.d1{animation-delay:.5s} .tut .key.d2{animation-delay:.25s} .tut .key.d3{animation-delay:.75s}
.tut .tag{position:absolute;font:16px KenneyMini,monospace;color:#fff;white-space:nowrap}
.tut .bub{position:absolute;padding:1px 5px;background:#fbf5e6;border:2px solid #3f2631;font:16px KenneyMini,monospace;color:#3f2631;white-space:nowrap}
.tut .bub:after{content:'';position:absolute;left:8px;bottom:-6px;border:4px solid transparent;border-top-color:#3f2631}
.tut .bar{position:absolute;background:#262b44;border:2px solid #3f2631;overflow:hidden}
.tut .bar i{position:absolute;left:0;right:0;bottom:0;background:#84c669}
.tut .fill{animation:tutFill 3.2s steps(16) infinite}
.tut .bob{animation:tutBob .8s steps(2) infinite} .tut .rise{animation:tutRise 2s steps(8) infinite alternate}
.tut .wob{transform-origin:50% 100%;animation:tutWob 2.4s steps(8) infinite alternate}
.tut .pop{animation:tutPop 1.6s steps(4) infinite} .tut .pop.d1{animation-delay:.55s} .tut .pop.d2{animation-delay:1.1s}
.tut .blink{animation:tutBlink 1s steps(1) infinite} .tut .walk{animation:tutWalk 4s steps(16) infinite alternate}
.tut .run1{animation:tutRun 3s steps(12) infinite} .tut .run2{animation:tutRun 3.6s steps(12) infinite}
.tut .type{overflow:hidden;white-space:nowrap;animation:tutType 3s steps(14) infinite}
.tut .ring{position:absolute;border:3px solid #fdbe53;border-radius:50%;box-shadow:0 0 0 2px #3f2631,inset 0 0 0 2px #3f2631;animation:tutRing 1.2s steps(3) infinite alternate}
.tut .star{animation:tutStar 2.4s steps(1) infinite}
@keyframes tutHit{0%{transform:translateY(0)}50%{transform:translateY(2px);box-shadow:inset 0 -2px 0 #c0cbdc;background:#fdbe53}}
@keyframes tutFill{0%{height:0}100%{height:100%}}
@keyframes tutBob{50%{transform:translateY(-2px)}}
@keyframes tutRise{0%{transform:translateY(0)}100%{transform:translateY(-18px)}}
@keyframes tutWob{0%{transform:rotate(-34deg)}100%{transform:rotate(34deg)}}
@keyframes tutPop{0%,100%{transform:translateY(30px)}30%,70%{transform:translateY(0)}}
@keyframes tutBlink{50%{opacity:0}}
@keyframes tutWalk{0%{transform:translateX(0)}100%{transform:translateX(96px)}}
@keyframes tutRun{0%{transform:translateX(0)}100%{transform:translateX(200px)}}
@keyframes tutType{0%{width:0}100%{width:154px}}
@keyframes tutRing{0%{transform:scale(1)}100%{transform:scale(1.12)}}
@keyframes tutStar{0%,33%{opacity:.25}34%,100%{opacity:1}}
.tut-help{width:30px;height:30px;padding:0;font:16px KenneyMini,monospace;color:#fdbe53;background:#262b44;border:2px solid #3f2631;box-shadow:inset 0 -3px 0 #4a5773;cursor:pointer}
.tut-help:hover{filter:brightness(1.2)} .tut-help:active{transform:translateY(2px)}
`;

const at = (x, y, w, h) => `left:${x}px;top:${y}px${w ? `;width:${w}px` : ''}${h ? `;height:${h}px` : ''}`;
const key = (label, x, y, cls = 'hit') => `<i class="key ${cls}" style="${at(x, y)}">${label}</i>`;
const tag = (text, x, y, color = '#ffffff') => `<i class="tag" style="${at(x, y)};color:${color}">${text}</i>`;
const box = (x, y, w, h, bg, extra = '') => `<i class="ab" style="${at(x, y, w, h)};background:${bg};${extra}"></i>`;
const person = (ui, look, rank, x, y, cls = '', frame = 'down_0') => `<i class="ab ${cls}" style="${at(x - 8, y - 14)}">${ui.look(look, rank, 3, frame)}</i>`;
const bar = (x, y, w, h, cls = 'fill', color = '#84c669') => `<i class="bar" style="${at(x, y, w, h)}"><i class="${cls}" style="background:${color}"></i></i>`;

const TUTORIALS = {
  pitch: { title: 'HOW TO PITCH', pages: [
    { clip: 'pitch-1-tap-space', scene: ui => box(0, 0, 288, 34, '#3d212d') + box(126, 62, 36, 34, '#7b4d3e', 'border:2px solid #3f2631') + person(ui, 7, 0, 128, 26, 'rise') +
        bar(22, 16, 14, 80) + tag('LARP', 14, 98, '#fdbe53') + key('SPACE', 188, 70) + tag('TAP TAP', 186, 50, '#fdbe53'),
      text: '<b>Tap SPACE</b> again and again (or the big button) to pitch. Keep talking and your valuation floats higher. Stop and it stalls. Nobody checks the numbers.' },
    { clip: 'pitch-2-steer', scene: () => box(84, 24, 120, 12, '#e84537', 'border:2px solid #3f2631') + box(122, 26, 44, 12, '#84c669') +
        `<i class="ab wob" style="${at(142, 14, 4, 52)};background:#fdbe53;border:2px solid #3f2631"></i>` + box(136, 64, 16, 8, '#3f2631') +
        key('A', 96, 84, 'hit') + key('D', 168, 84, 'hit d1') + tag('or the arrows', 102, 108, '#c0cbdc'),
      text: 'Your story wobbles. Tap <b>A</b> and <b>D</b> (or the arrows) to keep the needle in the <b>green</b>. Drift into the red and the VCs suddenly remember another meeting.' },
    { clip: 'pitch-3-meter-stars', scene: ui => bar(30, 14, 18, 90) + box(26, 40, 26, 2, '#fdbe53') + box(26, 70, 26, 2, '#fdbe53') + tag('SERIES A', 58, 32, '#fdbe53') + tag('SEED', 58, 62, '#fdbe53') +
        `<i class="ab star" style="${at(170, 30)}">${ui.icon('star', 2)}</i><i class="ab star" style="${at(204, 30)};animation-delay:.8s">${ui.icon('star', 2)}</i><i class="ab star" style="${at(238, 30)};animation-delay:1.6s">${ui.icon('star', 2)}</i>` +
        person(ui, 11, 1, 196, 66, 'bob'),
      text: 'Stay in the green to fill the <b>LARP Meter</b>. Close the SEED and SERIES A checkpoints, end with a full meter and collect your stars. Three stars makes you a thought leader.' },
  ] },
  poach: { title: 'HOW TO POACH', pages: [
    { clip: 'poach-1-bonk', scene: ui => [0, 1, 2].map(i => box(36 + i * 76, 52, 60, 46, '#8b9bb4', 'border:2px solid #3f2631') +
        `<i class="ab pop d${i}" style="${at(54 + i * 76, 52)}">${ui.look(31 * i + 5, i, 2)}</i>` + box(36 + i * 76, 82, 64, 18, '#c19c94', 'border:2px solid #3f2631')).join('') +
        key('Q', 58, 14, 'hit') + key('W', 134, 14, 'hit d2') + key('E', 210, 14, 'hit d1'),
      text: 'Raid a rival office. Workers pop out of cubicles: hit the cubicle\'s key (<b>Q W E</b>, <b>A S D</b>, <b>Z X C</b>) or tap it to bonk them onto your payroll.' },
    { clip: 'poach-2-hr-lawsuit', scene: ui => person(ui, 3, 0, 44, 40, 'bob') + tag('INTERN', 30, 92, '#84c669') + person(ui, 9, 3, 128, 40, 'bob') + tag('10X DEV', 112, 92, '#fdbe53') +
        person(ui, 21, 2, 212, 40) + tag('HR', 220, 92, '#e84537') + box(206, 34, 44, 4, '#e84537', 'transform:rotate(-40deg);top:58px') + box(206, 34, 44, 4, '#e84537', 'transform:rotate(40deg);top:58px'),
      text: 'Interns are cheap, a <b>10x dev</b> is gold and keeps your combo going. Never bonk <b>HR</b>: that is a lawsuit, and lawyers bill by the hour.' },
    { clip: 'poach-3-payroll', scene: ui => tag('TIME 9.8s', 20, 16, '#e84537') + tag('COMBO 5x', 176, 16, '#fdbe53') + bar(20, 46, 248, 16, 'fill', '#fdbe53') + person(ui, 12, 1, 128, 70, 'bob'),
      text: 'The raid is short. Chain hits for a <b>combo</b>, miss and it resets. Then pick who joins your <b>payroll</b>: they take a desk at your HQ and start asking about equity.' },
  ] },
  duel: { title: 'HOW TO DUEL', pages: [
    { clip: 'duel-1-type', scene: () => box(14, 22, 260, 44, '#262b44', 'border:2px solid #3f2631') + tag('pivot synergy moat', 24, 34, '#52607c') +
        `<i class="tag type" style="${at(24, 34)};color:#fbf5e6">pivot synergy</i>` + `<i class="ab blink" style="${at(178, 34, 2, 16)};background:#fdbe53"></i>` +
        key('A', 60, 80, 'hit') + key('S', 88, 80, 'hit d2') + key('D', 116, 80, 'hit d1') + key('BKSP', 164, 80, 'hit d3'),
      text: 'Type the passage as fast as you can. A typo turns red: <b>Backspace</b> fixes it. Autocorrect is for founders without conviction.' },
    { clip: 'duel-2-race', scene: ui => box(0, 40, 288, 28, '#c19c94') + box(0, 84, 288, 28, '#c19c94') + box(268, 36, 4, 80, '#fbf5e6') +
        person(ui, 5, 1, 8, 28, 'run1', 'right_0') + person(ui, 14, 2, 8, 72, 'run2', 'right_0') + tag('FINISH', 230, 14, '#fdbe53'),
      text: 'Every correct word moves your racer. <b>First to the end of the passage wins.</b> Words per minute are your new personality.' },
    { clip: 'duel-3-result', scene: ui => `<i class="ab" style="${at(70, 24)}">${ui.icon('rp', 3)}</i>` + tag('+25 LP', 120, 34, '#84c669') + `<i class="ab" style="${at(70, 70)}">${ui.icon('skull', 3)}</i>` + tag('-10 LP', 120, 80, '#e84537'),
      text: 'Duels are played for <b>LARP points (LP)</b> and the cash you both bet. The winner takes the pot, the loser posts a vulnerable update about it.' },
  ] },
  welcome: { title: 'WELCOME, FOUNDER', pages: [
    { clip: 'welcome-1-rank-up', scene: ui => `<i class="ab" style="${at(34, 30)}">${ui.icon('crest0', 4)}</i>` + tag('GARAGE PROMPT BRO', 8, 96, '#c0cbdc') + tag('>>>', 128, 50, '#fdbe53') +
        `<i class="ab bob" style="${at(196, 30)}">${ui.icon('crest4', 4)}</i>` + tag('AGI OVERLORD', 168, 96, '#fdbe53'),
      text: 'You start as a <b>Garage Prompt Bro</b>. Earn <b>LARP points (LP)</b> to rank up, all the way to <b>AGI Overlord</b>. Walk with <b>WASD</b> or the arrows, <b>Enter</b> to chat, <b>Tab</b> for your HypePad.' },
    { clip: 'welcome-2-walk-to-pitch', scene: ui => person(ui, 4, 1, 70, 64, 'bob') + `<i class="ab" style="${at(104, 26)}">${ui.icon('rp', 3)}</i>` + tag('+ LP', 140, 34, '#84c669') +
        `<i class="ab" style="${at(104, 62)}">${ui.icon('cash', 3)}</i>` + tag('+ CASH', 140, 70, '#fdbe53') + `<i class="ab" style="${at(218, 44)}">${ui.icon('energy_pallet', 3)}</i>` + tag('COSTS', 214, 82, '#c0cbdc'),
      text: 'Walk up to a <b>VC table</b> (the gold icon) and press <b>E</b> to <b>pitch</b>: the main way to earn LP and cash. Every pitch and raid costs <b>energy</b>, which refills by itself. Drinks in ITEMS top it up.' },
    { clip: 'welcome-3-raid-and-hire', scene: ui => person(ui, 7, 0, 60, 64, 'pop') + person(ui, 9, 0, 96, 64, 'pop d1') + person(ui, 11, 0, 132, 64, 'pop d2') +
        `<i class="ab" style="${at(190, 30)}">${ui.icon('employees', 3)}</i>` + tag('HIRE OR', 180, 70, '#84c669') + tag('GHOST', 186, 88, '#ff706d'),
      text: 'Walk up to a <b>rival office</b> (the red target) and press <b>E</b> to <b>raid</b> it and poach people. Nobody joins for free: pick who to hire, each with their own price and pay. Hired staff earn you cash every minute.' },
    { clip: 'welcome-4-hq', scene: ui => `<i class="ab" style="${at(30, 30)}">${ui.icon('desks', 3)}</i>` + tag('SEATS', 22, 70, '#c0cbdc') + `<i class="ab" style="${at(110, 30)}">${ui.icon('income', 3)}</i>` + tag('CASH', 106, 70, '#fdbe53') +
        `<i class="ab" style="${at(190, 30)}">${ui.icon('energy_pallet', 3)}</i>` + tag('ENERGY', 178, 70, '#84c669'),
      text: 'Build your <b>HQ</b>: buy furniture in the SHOP and place it. <b>Desks</b> seat staff, servers make cash, coffee makes energy. Earnings pile up only for a while, so <b>collect</b> them in the HQ tab.' },
    { clip: 'welcome-5-demo-day', scene: ui => `<i class="ring" style="${at(108, 26, 72, 72)}"></i>` + person(ui, 2, 1, 120, 40, 'bob') + person(ui, 8, 3, 142, 44, 'bob') +
        tag('DEMO DAY 23 s', 92, 8, '#fdbe53') + key('M', 236, 80, 'hit') + tag('MAP', 228, 58, '#c0cbdc'),
      text: '<b>Demo Day</b> jumps around the city, and games there pay several times more. Press <b>M</b> for the map: it shows Demo Day, VC tables and rival offices.' },
    { clip: 'welcome-6-ride-and-duel', scene: ui => `<i class="ab" style="${at(40, 36)}">${ui.icon('up', 3)}</i>` + tag('RIDE TAB', 92, 50, '#fdbe53') + box(150, 96, 120, 14, '#4a4d5c') + person(ui, 5, 2, 230, 64, 'bob'),
      text: 'Running late? Book a ride in the HypePad <b>RIDE</b> tab: cars from a main road, flights from anywhere. Tap any founder to see their profile or <b>duel</b> them. Good luck, founder.' },
  ] },
};
export const TUT_GAMES = Object.keys(TUTORIALS);

const store = () => { try { return window.localStorage; } catch { return null; } };
export const tutorialSeen = game => store()?.getItem('tut:' + game) === '1';
export const resetTutorials = () => TUT_GAMES.forEach(g => store()?.removeItem('tut:' + g));

let styled = false;
const CLIPS = new URL('../assets/tutorial/', import.meta.url).href;
const clipUrl = (name, ext) => `${CLIPS}${name}.${ext}`;
const calm = () => { try { return matchMedia('(prefers-reduced-motion: reduce)').matches || !!JSON.parse(localStorage.getItem('agiisherebro.settings') || '{}').reduceMotion; } catch { return false; } };
const blobs = new Map(); let preloading = null;
const src = (name, ext) => blobs.get(`${name}.${ext}`) || clipUrl(name, ext);
/** Download every tutorial clip once, so a tutorial never waits on the network (the start screen shows this as part of
 *  its progress). Tutorials the player hasn't seen go first (the welcome tour leads), the rest after for the "?" buttons.
 *  One file at a time at low priority, so the game's own art comes first. Safe to call more than once. */
export function preloadTutorials(onProgress) {
  if (onProgress) (preloadTutorials.listeners ||= []).push(onProgress);
  if (preloading) return preloading;
  const games = ['welcome', 'pitch', 'poach', 'duel'].sort((a, b) => tutorialSeen(a) - tutorialSeen(b));
  const files = games.flatMap(g => TUTORIALS[g].pages.flatMap(p => p.clip ? [[p.clip, 'jpg'], [p.clip, 'mp4']] : []));
  let done = 0; const tell = () => (preloadTutorials.listeners || []).forEach(f => f(done / files.length));
  return (preloading = (async () => {
    for (const [name, ext] of files) {
      try { const r = await fetch(clipUrl(name, ext), { priority: 'low' }); if (r.ok) blobs.set(`${name}.${ext}`, URL.createObjectURL(await r.blob())); } catch { /* the page loads it itself */ }
      done++; tell();
    }
  })());
}
const addStyle = () => { if (styled) return; styled = true; const st = document.createElement('style'); st.textContent = CSS; document.head.appendChild(st); };

/** One page's picture: the looping clip over its poster frame, or the drawn pixel scene if the clip can't play. */
function shot(ui, p) {
  const el = document.createElement('div'); el.className = 'tut-shot';
  const fallback = () => { el.innerHTML = `<div class="tut-stage">${p.scene(ui)}</div>`; };
  if (!p.clip) { fallback(); return { el, stop() {} }; }
  const img = new Image(); img.alt = ''; img.decoding = 'async'; img.src = src(p.clip, 'jpg'); img.onerror = () => img.remove();
  const v = document.createElement('video');
  v.muted = v.defaultMuted = true; v.loop = true; v.playsInline = true; v.autoplay = true; v.preload = 'auto';
  v.setAttribute('muted', ''); v.setAttribute('playsinline', ''); v.setAttribute('disablepictureinpicture', ''); v.setAttribute('aria-hidden', 'true');
  v.addEventListener('playing', () => v.classList.add('ready'), { once: true });
  v.addEventListener('error', fallback, { once: true });
  v.src = src(p.clip, 'mp4');
  el.append(img, v); v.play()?.catch(() => {});
  return { el, video: v, stop() { v.pause(); v.removeAttribute('src'); v.load(); } };
}

export async function showTutorial(ui, game, { force = false } = {}) {
  const tut = TUTORIALS[game]; if (!tut || (!force && tutorialSeen(game))) return false;
  addStyle();
  await Promise.all([ui.atlas, ui.iconsReady].filter(Boolean));
  preloadTutorials();
  return new Promise(res => {
    let page = -1, cur = null, raf = 0, closed = false;
    const back = document.createElement('div'); back.className = 'ui-back tut' + (calm() ? ' calm' : '');
    back.innerHTML = `<div class="ui-panel tut-panel" role="dialog" aria-modal="true"><h3><span class="tut-title"></span><span class="tut-count"></span></h3><div class="body">
      <div class="tut-film"><i class="tut-loop"></i></div><div class="tut-txt" aria-live="polite"></div>
      <label class="tut-skip"><input type="checkbox" checked> Don't show again</label></div>
      <div class="tut-nav"><div class="tut-dots">${tut.pages.map((_, i) => `<i data-i="${i}" title="Page ${i + 1}"></i>`).join('')}</div><button class="ui-btn ghost" data-a="back">BACK</button><button class="ui-btn ok" data-a="next">NEXT</button></div></div>`;
    const $ = s => back.querySelector(s), bBack = $('[data-a=back]'), bNext = $('[data-a=next]'), film = $('.tut-film'), loop = $('.tut-loop'), txt = $('.tut-txt');
    $('.tut-title').textContent = tut.title;
    // the gold line under the clip tracks how far through its loop it is
    const tick = () => { const v = cur?.video; loop.style.transform = `scaleX(${v && v.duration ? Math.min(1, v.currentTime / v.duration) : 0})`; if (!closed) raf = requestAnimationFrame(tick); };
    const show = (n, dir = 1) => {
      if (n === page) return;
      const p = tut.pages[n], last = n === tut.pages.length - 1, first = page < 0, still = calm() || first;
      page = n;
      const next = shot(ui, p), old = cur; cur = next;
      if (!first) next.el.classList.add(still ? 'fade' : dir > 0 ? 'from-r' : 'from-l', ...(still ? ['from-r'] : []));
      film.insertBefore(next.el, loop);
      if (old) {
        requestAnimationFrame(() => { old.el.classList.add(calm() ? 'fade' : dir > 0 ? 'to-l' : 'to-r', ...(calm() ? ['to-l'] : [])); });
        setTimeout(() => { old.stop(); old.el.remove(); }, 380);
      }
      requestAnimationFrame(() => requestAnimationFrame(() => next.el.classList.remove('from-r', 'from-l')));
      $('.tut-count').textContent = tut.pages.length > 1 ? `${n + 1}/${tut.pages.length}` : '';
      if (first) txt.innerHTML = p.text;
      else { txt.classList.add('swap'); setTimeout(() => { if (page === n) { txt.innerHTML = p.text; txt.classList.remove('swap'); } }, 140); }
      back.querySelectorAll('.tut-dots i').forEach((d, i) => d.classList.toggle('on', i === n));
      bBack.style.visibility = n ? 'visible' : 'hidden'; bNext.textContent = last ? 'GOT IT' : 'NEXT'; bNext.focus({ preventScroll: true });
    };
    const close = () => {
      if (closed) return; closed = true; cancelAnimationFrame(raf);
      if ($('.tut-skip input').checked) store()?.setItem('tut:' + game, '1');
      removeEventListener('keydown', onKey, true); back.classList.remove('on'); setTimeout(() => { cur?.stop(); back.remove(); }, 160); res(true);
    };
    const go = d => { const n = page + d; if (n >= tut.pages.length) return close(); if (n >= 0) show(n, d); };
    const onKey = e => {
      if (e.target.closest?.('input[type=text],textarea')) return;
      e.stopPropagation();
      if (e.key === 'Escape') { e.preventDefault(); close(); }
      else if (e.key === 'Enter' || e.key === 'ArrowRight') { e.preventDefault(); go(1); }
      else if (e.key === 'ArrowLeft') { e.preventDefault(); go(-1); }
      else if (e.key !== 'Tab' && e.key !== ' ') e.preventDefault();
    };
    back.addEventListener('click', e => {
      if (e.target === back) return close();
      const dot = e.target.closest('.tut-dots i'); if (dot) { const i = +dot.dataset.i; return show(i, i > page ? 1 : -1); }
      const a = e.target.closest('[data-a]')?.dataset.a; if (a) go(a === 'next' ? 1 : -1);
    });
    // swipe the clip left or right on touch screens
    let sx = null;
    film.addEventListener('pointerdown', e => { sx = e.clientX; });
    film.addEventListener('pointerup', e => { if (sx === null) return; const dx = e.clientX - sx; sx = null; if (Math.abs(dx) > 40) go(dx < 0 ? 1 : -1); });
    film.addEventListener('pointercancel', () => { sx = null; });
    addEventListener('keydown', onKey, true); document.body.appendChild(back); show(0); raf = requestAnimationFrame(tick); requestAnimationFrame(() => back.classList.add('on'));
  });
}

/** A small "?" button that opens the game's tutorial. parent: where to put it; style: extra CSS (e.g. its position). */
export function helpButton(ui, game, { parent = document.body, style = '' } = {}) {
  addStyle();
  const b = document.createElement('button'); b.className = 'tut-help'; b.textContent = '?'; b.title = 'How to play'; b.setAttribute('aria-label', 'How to play');
  if (style) b.style.cssText = style;
  b.addEventListener('click', e => { e.stopPropagation(); b.blur(); showTutorial(ui, game, { force: true }); });
  parent.appendChild(b); return b;
}
