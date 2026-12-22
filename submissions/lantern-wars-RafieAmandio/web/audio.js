// Every sound is synthesized: no audio files. Starts on the first key press (browser rule).
let AC, master, muff, dry;
function ac() {
  if (!AC) {
    AC = new AudioContext(); master = AC.createGain(); master.gain.value = 0.8;
    // the world goes through 'muff', a lowpass that closes as a Hollow nears; fear sounds go 'dry', past it
    muff = AC.createBiquadFilter(); muff.type = 'lowpass'; muff.frequency.value = 20000; master.connect(muff).connect(AC.destination);
    dry = AC.createGain(); dry.gain.value = 0.8; dry.connect(AC.destination);
  }
  return AC;
}
function tone(f, d, { type = 'triangle', v = 0.06, slide = 0, at = 0, out } = {}) {
  const a = ac(), o = a.createOscillator(), g = a.createGain(), t = a.currentTime + at;
  o.type = type; o.frequency.setValueAtTime(f, t); if (slide) o.frequency.exponentialRampToValueAtTime(f * slide, t + d);
  g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(v, t + 0.01); g.gain.exponentialRampToValueAtTime(0.0001, t + d);
  o.connect(g).connect(out || master); o.start(t); o.stop(t + d + 0.05);
}
function panned(pan) { const P = ac().createStereoPanner(); P.pan.value = Math.max(-1, Math.min(1, pan)); P.connect(dry); return P; }
function noiseBuf(sec) { const a = ac(), b = a.createBuffer(1, a.sampleRate * sec, a.sampleRate), ch = b.getChannelData(0); for (let i = 0; i < ch.length; i++) ch[i] = Math.random() * 2 - 1; return b; }
function noise(d, { f = 1200, q = 1, v = 0.05, sweep = 0, at = 0, out } = {}) {
  const a = ac(), n = Math.floor(a.sampleRate * d), b = a.createBuffer(1, n, a.sampleRate), ch = b.getChannelData(0);
  for (let i = 0; i < n; i++) ch[i] = Math.random() * 2 - 1;
  const s = a.createBufferSource(), bp = a.createBiquadFilter(), g = a.createGain(), t = a.currentTime + at;
  s.buffer = b; bp.type = 'bandpass'; bp.frequency.setValueAtTime(f, t); bp.Q.value = q; if (sweep) bp.frequency.exponentialRampToValueAtTime(f * sweep, t + d);
  g.gain.setValueAtTime(0.0001, t); g.gain.linearRampToValueAtTime(v, t + d * 0.3); g.gain.linearRampToValueAtTime(0.0001, t + d);
  s.connect(bp).connect(g).connect(out || master); s.start(t);
}
// recorded horror sounds (web/sfx/*.mp3, made with ElevenLabs). Any that load replace
// the synthesized version; the rest stay synthesized.
const S = {};
export async function loadSamples() {
  const names = ['moan-1', 'moan-2', 'moan-3', 'hiss', 'shriek', 'sting', 'heart', 'whisper', 'dread-loop', 'breath-loop'];
  await Promise.all(names.map(async n => { try { const r = await fetch(`sfx/${n}.mp3`); if (r.ok) S[n] = await ac().decodeAudioData(await r.arrayBuffer()); } catch {} }));
}
function play(n, { v = 1, pan = 0, rate = 1, out } = {}) {
  const b = S[n]; if (!b) return false;
  const a = ac(), s = a.createBufferSource(), g = a.createGain(); s.buffer = b; s.playbackRate.value = rate; g.gain.value = v;
  s.connect(g).connect(out || panned(pan)); s.start(); return true;
}
function loopOf(n, out) { const a = ac(), s = a.createBufferSource(), g = a.createGain(); s.buffer = S[n]; s.loop = true; g.gain.value = 0; s.connect(g).connect(out); s.start(); return g; }
const PENTA = [0, 2, 4, 7, 9, 12, 14, 16, 19, 21, 24];
// the act beds: one quiet layer per act, crossfaded. dusk = an open fifth pad; the witching hour = a low minor
// drone; the chorus = a rising choir of detuned voices
let BEDS = null;
function beds() {
  if (BEDS) return BEDS;
  const a = ac(), mk = (freqs, type, lp) => { const g = a.createGain(); g.gain.value = 0; const f = a.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = lp; f.connect(g).connect(master);
    for (const [hz, det] of freqs) { const o = a.createOscillator(); o.type = type; o.frequency.value = hz; o.detune.value = det; const v = a.createGain(); v.gain.value = 0.3; o.connect(v).connect(f); o.start(); } return g; };
  const witch = mk([[55, 0], [65.4, 4], [82.4, -3]], 'sawtooth', 260);
  BEDS = [mk([[110, 0], [164.8, 5], [220, -4]], 'sine', 900), witch, mk([[220, -8], [261.6, 7], [329.6, -6], [392, 9], [440, 4]], 'sawtooth', 1400)];
  return BEDS;
}
export const sfx = {
  unlock: () => ac().resume(),
  // perfect: a chime that climbs the pentatonic scale with the streak
  perfect: streak => { const n = PENTA[Math.min(PENTA.length - 1, streak)]; const f = 523 * 2 ** (n / 12); tone(f, 0.35, { v: 0.09 }); tone(f * 2, 0.25, { v: 0.03, at: 0.02 }); tone(f * 1.5, 0.3, { v: 0.04, at: 0.07 }); },
  good: () => tone(440, 0.2, { v: 0.06 }),
  fizzle: () => noise(0.25, { f: 2500, sweep: 0.3, v: 0.05 }),
  charge: () => tone(300, 0.08, { type: 'sine', v: 0.02, slide: 1.4 }),
  reveal: oc => [0, 4, 7, 12].slice(0, 1 + Math.min(3, oc)).forEach((s, i) => tone(392 * 2 ** (s / 12), 0.22, { v: 0.05, at: 0.05 + i * 0.06 })),
  bank: n => { noise(0.4, { f: 500, sweep: 4, v: 0.05 }); for (let i = 0; i < Math.min(6, n); i++) tone(660 * 2 ** (PENTA[i] / 12), 0.2, { v: 0.05, at: 0.1 + i * 0.07 }); },
  // the Hollow sting: a sharp dissonant stab over a falling noise, then the low groan
  sting: () => { if (play('sting', { v: 1, out: dry })) return; tone(1568, 0.35, { type: 'square', v: 0.05, slide: 0.94 }); tone(1661, 0.35, { type: 'square', v: 0.045, slide: 0.9 }); noise(0.12, { f: 6000, v: 0.12 }); noise(0.9, { f: 900, sweep: 0.15, v: 0.09, at: 0.05 }); tone(98, 1.1, { type: 'sawtooth', v: 0.06, slide: 0.5, at: 0.08 }); },
  // dread: a low double thump, louder as a Hollow closes in
  heart: v => { if (play('heart', { v: 0.5 + 0.7 * v, out: dry })) return; ac(); tone(58, 0.13, { type: 'sine', v: 0.2 * v, slide: 0.6, out: dry }); tone(52, 0.15, { type: 'sine', v: 0.14 * v, slide: 0.6, at: 0.17, out: dry }); noise(0.05, { f: 120, q: 1, v: 0.1 * v, out: dry }); },
  // a Hollow has noticed you: a breathy hiss with a rising whistle in it
  hiss: (pan = 0) => { if (play('hiss', { v: 0.9, pan })) return; const P = panned(pan); noise(0.8, { f: 3800, q: 0.7, v: 0.07, sweep: 0.35, out: P }); noise(1.0, { f: 650, q: 7, v: 0.06, sweep: 1.8, at: 0.12, out: P }); },
  whiff: () => noise(0.18, { f: 1400, q: 1.5, v: 0.05, sweep: 0.5 }),
  caught: () => { tone(110, 0.8, { type: 'sawtooth', v: 0.05, slide: 0.5 }); noise(0.6, { f: 300, v: 0.08 }); },
  flare: () => { noise(0.5, { f: 3000, sweep: 0.2, v: 0.08 }); tone(880, 0.4, { v: 0.05, slide: 2 }); },
  horn: () => { tone(220, 0.7, { type: 'sawtooth', v: 0.025, slide: 1.5 }); tone(330, 0.8, { v: 0.04, at: 0.2 }); },
  ping: () => { tone(1320, 0.12, { v: 0.04 }); tone(1760, 0.15, { v: 0.03, at: 0.08 }); },
  step: () => noise(0.05, { f: 400, q: 2, v: 0.012 }),
  bed: act => { const b = beds(), t = ac().currentTime; b.forEach((g, i) => { g.gain.cancelScheduledValues(t); g.gain.setTargetAtTime(i === act ? [0.05, 0.06, 0.03][i] : 0, t, 2.5); }); },
  toll: n => { for (let i = 0; i < n; i++) for (const [m, v] of [[1, 0.08], [2.01, 0.035], [2.76, 0.025], [5.4, 0.01]]) tone(98 * m, 4, { type: 'sine', v, at: i * 1.6 }); },
  // ambience
  bell: () => { const f = 196 * (Math.random() < 0.5 ? 1 : 1.5); for (const [m, v] of [[1, 0.04], [2.01, 0.02], [2.76, 0.015], [5.4, 0.006]]) tone(f * m, 3.5, { type: 'sine', v }); },
  whisper: () => { if (play('whisper', { v: 0.6, pan: Math.random() * 2 - 1 })) return; const f = 900 + Math.random() * 900; noise(1.6, { f, q: 8, v: 0.025, sweep: 0.6 + Math.random() * 0.8 }); noise(1.1, { f: f * 1.7, q: 10, v: 0.012, sweep: 1.3, at: 0.4 }); },
  // the dread bed, held while a Hollow hunts you (v 0..1, pan toward it):
  // a low detuned growl whose filter opens as it closes in, ragged breathing, a thin ringing at the end,
  // and the rest of the world muffled under it
  dread: (v, pan) => {
    const a = ac(), t = a.currentTime;
    if (!sfx._dr) {
      const P = a.createStereoPanner(); P.connect(dry);
      const g = a.createGain(); g.gain.value = 0; g.connect(P);
      const lp = a.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 100; lp.Q.value = 7; lp.connect(g);
      for (const f of [41.2, 43.9, 61.4]) { const o = a.createOscillator(), og = a.createGain(); o.type = 'sawtooth'; o.frequency.value = f; og.gain.value = 0.33; o.connect(og).connect(lp); o.start(); }
      const n = a.createBufferSource(); n.buffer = noiseBuf(2); n.loop = true;
      const bp = a.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 480; bp.Q.value = 2.2;
      const swell = a.createGain(); swell.gain.value = 0.5; const lfo = a.createOscillator(), lg = a.createGain(); lfo.frequency.value = 0.34; lg.gain.value = 0.5; lfo.connect(lg).connect(swell.gain); lfo.start();
      const bg = a.createGain(); bg.gain.value = 0; n.connect(bp).connect(swell).connect(bg).connect(P); n.start();
      const ring = a.createOscillator(), tg = a.createGain(); ring.type = 'sine'; ring.frequency.value = 7350; tg.gain.value = 0; ring.connect(tg).connect(dry); ring.start();
      sfx._dr = { g, lp, bg, P, tg, lfo };
    }
    const D = sfx._dr;
    if (!D.rec && S['dread-loop'] && S['breath-loop']) { D.rec = { drone: loopOf('dread-loop', D.P), breath: loopOf('breath-loop', D.P) }; D.g.disconnect(); D.bg.disconnect(); }
    if (D.rec) { D.rec.drone.gain.setTargetAtTime(v * 0.9, t, 0.3); D.rec.breath.gain.setTargetAtTime(v > 0.25 ? (v - 0.25) * 1.2 : 0, t, 0.3); }
    D.g.gain.setTargetAtTime(v * 0.1, t, 0.25);
    D.lp.frequency.setTargetAtTime(90 + v * v * 800, t, 0.3);
    D.bg.gain.setTargetAtTime(v * 0.14, t, 0.3);
    D.lfo.frequency.setTargetAtTime(0.34 + v * 0.9, t, 0.5); // breathing quickens
    D.P.pan.setTargetAtTime(Math.max(-1, Math.min(1, pan)) * 0.8, t, 0.15);
    D.tg.gain.setTargetAtTime(v > 0.75 ? (v - 0.75) * 0.025 : 0, t, 0.4);
    muff.frequency.setTargetAtTime(v > 0.05 ? 700 + 19300 * (1 - v) ** 3 : 20000, t, 0.3);
  },
  // a Hollow somewhere out in the dark: a hollow, falling moan with a shiver in it (pan 0 = ahead)
  moan: (pan, v) => { const pick = ['moan-1', 'moan-2', 'moan-3'].filter(n => S[n]); if (pick.length && play(pick[Math.floor(Math.random() * pick.length)], { v: 0.25 + 0.75 * v, pan, rate: 0.85 + Math.random() * 0.3 })) return;
    const a = ac(), t = a.currentTime, g = a.createGain(), f0 = 120 + Math.random() * 70, o = a.createOscillator(), vib = a.createOscillator(), vg = a.createGain();
    g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(Math.max(0.0002, v * 0.08), t + 0.6); g.gain.exponentialRampToValueAtTime(0.0001, t + 2.4); g.connect(panned(pan));
    o.type = 'sawtooth'; o.frequency.setValueAtTime(f0, t); o.frequency.linearRampToValueAtTime(f0 * 1.15, t + 0.7); o.frequency.exponentialRampToValueAtTime(f0 * 0.55, t + 2.4);
    vib.frequency.value = 5 + Math.random() * 2; vg.gain.value = f0 * 0.035; vib.connect(vg).connect(o.frequency);
    for (const [ff, q] of [[640, 9], [1050, 11]]) { const bp = a.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.setValueAtTime(ff, t); bp.frequency.linearRampToValueAtTime(ff * 0.72, t + 2.4); bp.Q.value = q; o.connect(bp).connect(g); }
    o.start(t); vib.start(t); o.stop(t + 2.5); vib.stop(t + 2.5);
  },
  // it is right on you: a dissonant rising shriek
  shriek: pan => { if (play('shriek', { v: 1, pan })) return;
    const a = ac(), t = a.currentTime, g = a.createGain();
    g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.06, t + 0.04); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.75); g.connect(panned(pan));
    for (const f of [880, 934]) { const o = a.createOscillator(), m = a.createOscillator(), mg = a.createGain(); o.type = 'sawtooth'; o.frequency.setValueAtTime(f, t); o.frequency.exponentialRampToValueAtTime(f * 2.6, t + 0.55); m.frequency.value = 37; mg.gain.value = f * 0.25; m.connect(mg).connect(o.frequency); o.connect(g); o.start(t); m.start(t); o.stop(t + 0.8); m.stop(t + 0.8); }
    noise(0.35, { f: 5000, q: 0.8, v: 0.08, sweep: 0.5, out: panned(pan) });
  },
};
