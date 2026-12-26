// Sound, synthesised with WebAudio (no files). Nothing is created until the first click or key press
// (browsers forbid sound before a gesture), and the player can mute it (key M).
// Every sound is a few oscillators or a burst of filtered noise with a short envelope.
let ac = null, master = null, noiseBuf = null;
let muted = false;
try { muted = localStorage.getItem('nf-muted') === '1'; } catch (e) { /* private mode */ }
const last = {};   // sound name -> last time it played, so a drag does not machine-gun

function ensure() {
  if (ac) return ac.state === 'running' || ac.resume() || true;
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) return false;
  ac = new AC();
  master = ac.createGain(); master.gain.value = muted ? 0 : 0.5;
  master.connect(ac.destination);
  noiseBuf = ac.createBuffer(1, ac.sampleRate, ac.sampleRate);
  const d = noiseBuf.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  return true;
}

// Call from the first user gesture; later calls are free.
export function unlock() { ensure(); if (ac && ac.state === 'suspended') ac.resume(); startAmbient(); }

// A quiet moonlit pad (three detuned sines breathing slowly) and now and then a soft bell: the Nether at rest.
let ambient = false;
function startAmbient() {
  if (ambient || !ac) return;
  ambient = true;
  const bus = ac.createGain(); bus.gain.value = 0.07; bus.connect(master);
  const lp = ac.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 700; lp.connect(bus);
  [110, 164.8, 220.5, 329.6].forEach((f, i) => {
    const o = ac.createOscillator(), g = ac.createGain(), lfo = ac.createOscillator(), lg = ac.createGain();
    o.type = 'sine'; o.frequency.value = f * (1 + (i - 1.5) * 0.002);
    g.gain.value = 0.25;
    lfo.frequency.value = 0.05 + i * 0.03; lg.gain.value = 0.2; lfo.connect(lg); lg.connect(g.gain);
    o.connect(g); g.connect(lp); o.start(); lfo.start();
  });
  const NOTES = [440, 523.3, 587.3, 659.3, 784, 880];
  (function bell() {
    if (!muted && ac.state === 'running') tone('sine', NOTES[(Math.random() * NOTES.length) | 0], 0, 2.4, 0.05);
    setTimeout(bell, 6000 + Math.random() * 9000);
  })();
}
export function isMuted() { return muted; }
export function setMuted(m) {
  muted = m;
  try { localStorage.setItem('nf-muted', m ? '1' : '0'); } catch (e) { /* ignore */ }
  if (master) master.gain.value = m ? 0 : 0.5;
}

// One tone: frequency glides f0 -> f1 over `dur`, with an attack/decay envelope.
function tone(type, f0, f1, dur, vol, at = 0) {
  if (f1 === 0) f1 = f0;
  const t = ac.currentTime + at;
  const o = ac.createOscillator(), g = ac.createGain();
  o.type = type; o.frequency.setValueAtTime(f0, t);
  if (f1 !== f0) o.frequency.exponentialRampToValueAtTime(f1, t + dur);
  g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(vol, t + 0.012); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o.connect(g); g.connect(master); o.start(t); o.stop(t + dur + 0.02);
}

// A burst of noise through a band filter (a thud, a splash, a rustle).
function noise(freq, q, dur, vol, at = 0, type = 'bandpass') {
  const t = ac.currentTime + at;
  const s = ac.createBufferSource(), f = ac.createBiquadFilter(), g = ac.createGain();
  s.buffer = noiseBuf; f.type = type; f.frequency.setValueAtTime(freq, t); f.Q.value = q;
  g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(vol, t + 0.01); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  s.connect(f); f.connect(g); g.connect(master); s.start(t, Math.random() * 0.5); s.stop(t + dur + 0.02);
}

const SOUNDS = {
  plant() { tone('triangle', 330, 520, 0.12, 0.3); noise(1800, 2, 0.05, 0.12, 0.02); },
  water() { noise(2400, 0.8, 0.28, 0.28); noise(900, 1, 0.2, 0.2, 0.05); tone('sine', 700, 1200, 0.08, 0.1, 0.03); },
  harvest() { tone('triangle', 520, 520, 0.1, 0.3); tone('triangle', 660, 660, 0.1, 0.3, 0.07); tone('triangle', 880, 880, 0.18, 0.3, 0.14); },
  reap() { noise(3200, 0.6, 0.16, 0.22, 0, 'highpass'); },
  loot() { tone('sine', 880, 1320, 0.1, 0.18); },
  coin() { tone('square', 1318, 1318, 0.07, 0.12); tone('square', 1760, 1760, 0.22, 0.12, 0.07); },
  sell() { for (let i = 0; i < 4; i++) { tone('square', 1318 + i * 110, 1318 + i * 110, 0.06, 0.1, i * 0.055); tone('sine', 2637 + i * 200, 2637 + i * 200, 0.12, 0.08, i * 0.055); } },
  buy() { tone('triangle', 440, 440, 0.08, 0.25); tone('triangle', 660, 660, 0.16, 0.25, 0.07); },
  ripe() { tone('sine', 988, 988, 0.5, 0.18); tone('sine', 1319, 1319, 0.6, 0.15, 0.12); },
  warn() { tone('sawtooth', 220, 165, 0.25, 0.16); },
  nope() { tone('square', 200, 150, 0.14, 0.14); },
  level() { [523, 659, 784, 1047, 1319].forEach((f, i) => { tone('triangle', f, f, 0.4, 0.28, i * 0.09); tone('sine', f * 2, f * 2, 0.4, 0.08, i * 0.09); }); },
  rare() { [784, 988, 1175, 1568].forEach((f, i) => tone('triangle', f, f, 0.5, 0.25, i * 0.07)); noise(6000, 0.5, 0.5, 0.1, 0.1, 'highpass'); },
  click() { tone('sine', 520, 380, 0.05, 0.15); },
};
const MIN_GAP = { plant: 70, water: 90, reap: 120, loot: 60, coin: 60, nope: 250, warn: 600 };

export function play(name) {
  if (muted || !ensure() || !ac || ac.state !== 'running') return;
  const now = performance.now(), gap = MIN_GAP[name] || 40;
  if (now - (last[name] || -1e9) < gap) return;
  last[name] = now;
  if (SOUNDS[name]) SOUNDS[name]();
}

// Sounds follow the game's events (game.js lists them); nothing else in the game calls `play`.
export function listen(game) {
  const on = (name, fn) => game.on(name, fn);
  on('swing', () => play('reap'));
  on('loot', (e) => { if (e.kind === 'swing') play(e.tier >= 2 ? 'rare' : e.tier === 1 ? 'loot' : 'click'); });
  on('planted', () => play('plant'));
  on('watered', (e) => play(e.grace ? 'rare' : 'water'));
  on('harvest', () => play('harvest'));
  on('ripe', () => play('ripe'));
  on('rotting', () => play('warn'));
  on('rotted', () => play('nope'));
  on('sold', (e) => play(e.coins > 0 || e.points > 0 ? 'sell' : 'nope'));
  on('bought', () => play('buy'));
  on('helped', () => play('coin'));
  on('neighbourHelped', () => play('coin'));
  on('blessedCrops', () => play('rare'));
  on('rankUp', () => play('level'));
  on('restored', (e) => { play('level'); play('rare'); if (e.whole) setTimeout(() => play('level'), 350); });
  on('blessingSoon', () => play('warn'));
  on('blessingMoved', () => play('click'));
  on('refused', () => play('nope'));
}
export function toggleMute() { setMuted(!muted); return muted; }
