// Chiptune music and sound effects, synthesized with WebAudio (no files): square "pulse" leads, a triangle bass and
// filtered-noise drums, as on an 8-bit console. WebKit starts or resumes a context only inside a gesture handler, so
// main.js calls chip.start() on each click, pointer up and key press; the first one also starts the music loop.
// Every voice goes through one master gain (the music through its own gain into it); M (mute) sets both to 0, and
// muted, nothing is made at all.
const MASTER = 0.8, MUSIC = 0.3;
const hz = (midi) => 440 * 2 ** ((midi - 69) / 12);

// ---- the music: a 16-bar loop in D major at 120 bpm, I-vi-IV-V twice, then a bridge (IV V iii vi IV V I I).
// Each channel is [midi, beats] notes played back to back (midi 0: a rest); the noise channel's "pitch" is its filter.
const CHORDS = ['D', 'Bm', 'G', 'A', 'D', 'Bm', 'G', 'A', 'G', 'A', 'F#m', 'Bm', 'G', 'A', 'D', 'D'];
const ROOT = { D: 50, Bm: 47, G: 43, A: 45, 'F#m': 42 }; // D3 B2 G2 A2 F#2
const HAT = 120, SNARE = 96;
export const SONG = {
  bpm: 120, beats: 64,
  pulse: [
    [78, 1], [81, 1], [86, 1.5], [85, 0.5], /**/ [83, 2], [78, 1], [0, 1], /**/ [79, 1], [83, 1], [86, 1], [83, 1], /**/ [81, 3], [0, 1],
    [78, 0.5], [79, 0.5], [81, 1], [86, 1], [81, 1], /**/ [83, 1], [86, 1], [83, 1.5], [81, 0.5], /**/ [79, 1], [78, 1], [76, 1], [79, 1], /**/ [76, 2], [73, 1], [0, 1],
    [79, 1.5], [81, 0.5], [83, 2], /**/ [81, 1.5], [83, 0.5], [85, 2], /**/ [85, 1], [81, 1], [78, 1], [81, 1], /**/ [83, 3], [0, 1],
    [86, 1], [83, 1], [79, 1], [83, 1], /**/ [85, 1], [81, 1], [76, 1], [85, 1], /**/ [86, 2], [81, 1], [78, 1], /**/ [74, 2], [0, 2],
  ],
  triangle: CHORDS.flatMap((c) => [[ROOT[c], 1], [ROOT[c] + 7, 1], [ROOT[c] + 12, 1], [ROOT[c] + 7, 1]]), // root, fifth, octave, fifth
  noise: CHORDS.flatMap(() => [[HAT, 0.5], [HAT, 0.5], [SNARE, 0.5], [HAT, 0.5], [HAT, 0.5], [HAT, 0.5], [SNARE, 0.5], [HAT, 0.5]]),
};
// The note of `channel` that starts at `beat` (wrapped into the loop): {freq: Hz, or null for a rest, len: beats};
// {freq: null, len: 0} when no note starts there.
export function noteAt(song, channel, beat) {
  const b = ((beat % song.beats) + song.beats) % song.beats;
  let t = 0;
  for (const [m, len] of song[channel]) {
    if (Math.abs(t - b) < 1e-6) return { freq: m ? hz(m) : null, len };
    if ((t += len) > b) break;
  }
  return { freq: null, len: 0 };
}
const STEP = 0.5, AHEAD = 0.3; // schedule on an eighth-note grid, this many seconds ahead
const VOICE = { pulse: ['square', 0.12], triangle: ['triangle', 0.35] };

// ---- the sound effects: name -> (chip, vol 0..1) => void, each a few square/triangle blips and noise bursts.
export const SFX = {
  throw: (c, v) => c.burst(0.18, 1800, 0.25 * v, 'bandpass', 500),
  splat: (c, v) => c.burst(0.25, 700, 0.5 * v, 'lowpass', 150),
  avalanche: (c, v) => { c.burst(1.6, 400, 0.9 * v, 'lowpass', 60); c.burst(1.0, 120, 0.9 * v, 'lowpass', 40); },
  freeze: (c, v) => { c.tone('square', 1800, 2400, 0.06, 0.25 * v); c.burst(0.08, 4000, 0.5 * v, 'highpass'); },
  wrap: (c, v) => { c.burst(0.12, 3000, 0.6 * v, 'bandpass'); [1046.5, 1318.5, 1568].forEach((f, i) => c.tone('square', f, f, 0.08, 0.15 * v, i * 0.05)); }, // C6 E6 G6
  topple: (c, v) => { c.tone('triangle', 160, 50, 0.4, 0.8 * v); [1046.5, 1318.5, 1568].forEach((f, i) => c.tone('square', f, f, 0.3, 0.15 * v, 0.4 + i * 0.07)); },
  ping: (c, v) => { c.tone('square', 987.8, 987.8, 0.1, 0.15 * v); c.tone('square', 1318.5, 1318.5, 0.2, 0.15 * v, 0.1); }, // B5 E6
  deliver: (c, v) => [784, 987.8, 1174.7, 1568].forEach((f, i) => c.tone('square', f, f, 0.12, 0.15 * v, i * 0.06)), // G5 B5 D6 G6
  suit: (c, v) => { c.tone('square', 220, 55, 0.35, 0.2 * v); c.burst(0.35, 300, 0.4 * v, 'lowpass', 80); }, // a growl down
  crown: (c, v) => [523.3, 659.3, 784, 1046.5, 1318.5].forEach((f, i) => c.tone('square', f, f, i === 4 ? 0.4 : 0.1, 0.15 * v, i * 0.08)),
  win: (c, v) => [[523.3, 0], [659.3, 0.12], [784, 0.24], [1046.5, 0.36]].forEach(([f, at]) => c.tone('square', f, f, 0.45, 0.15 * v, at)), // C5 E5 G5 C6
  blizzard: (c, v) => { // E6 D6 B5 E6, over a gust; once a round, paced by the announcer like every sting
    [[1318.5, 0], [1174.7, 0.15], [987.8, 0.3], [1318.5, 0.6]].forEach(([f, at]) => c.tone('triangle', f, f, 0.45, 0.3 * v, at));
    c.burst(2.5, 900, 0.35 * v, 'bandpass', 250);
  },
  select: (c, v) => c.tone('square', 1046.5, 1046.5, 0.05, 0.12 * v),
};

export class Chip {
  constructor() { this.ac = null; this.master = null; this.music = null; this.muted = false; this.timer = null; this.next = 0; this.step = 0; this.noises = {}; }
  // Makes the context and gains if there are none, and resumes a context that is not running (Safari also suspends
  // it in a hidden tab).
  unlock() {
    try {
      if (!this.ac) {
        const ac = new (window.AudioContext || window.webkitAudioContext)();
        this.master = ac.createGain(); this.master.connect(ac.destination);
        this.music = ac.createGain(); this.music.connect(this.master);
        this.ac = ac; this.setMuted(this.muted);
      }
      if (this.ac.state !== 'running') this.ac.resume().catch(() => {});
    } catch { /* no audio is fine */ }
  }
  // unlock(), then the music loop if it is not playing yet. Call it from a gesture.
  start() {
    this.unlock();
    if (!this.ac || this.timer) return;
    this.next = this.ac.currentTime + 0.05; this.step = 0;
    this.timer = setInterval(() => this.tick(), 100);
    this.timer.unref?.(); // node tests: never hold the process open
    this.tick();
  }
  setMuted(m) {
    this.muted = !!m;
    if (this.master) { this.master.gain.value = m ? 0 : MASTER; this.music.gain.value = m ? 0 : MUSIC; }
  }
  // Schedules the loop's notes up to AHEAD s from now; a hidden tab's missed notes are skipped, not played late.
  tick() {
    try {
      if (!this.ac) return;
      const now = this.ac.currentTime, beat = 60 / SONG.bpm;
      if (this.next < now) this.next = now;
      for (; this.next < now + AHEAD; this.next += STEP * beat, this.step++) {
        if (this.muted) continue;
        for (const ch of ['pulse', 'triangle', 'noise']) {
          const n = noteAt(SONG, ch, this.step * STEP), at = this.next - now;
          if (!n.freq) continue;
          if (ch === 'noise') this.burst(n.freq > 4000 ? 0.04 : 0.12, n.freq, n.freq > 4000 ? 0.12 : 0.25, n.freq > 4000 ? 'highpass' : 'bandpass', 0, at, this.music);
          else this.tone(VOICE[ch][0], n.freq, n.freq, n.len * beat * 0.9, VOICE[ch][1], at, this.music);
        }
      }
    } catch { /* no audio is fine */ }
  }
  // Plays a sound effect (a SFX name) at vol 0..1; muted or without audio, nothing is made.
  sfx(name, vol = 1) {
    try {
      if (this.muted) return;
      this.unlock();
      if (this.ac) SFX[name](this, vol);
    } catch { /* no audio is fine */ }
  }
  noise(len) { // one decaying noise buffer per length, made once
    if (this.noises[len]) return this.noises[len];
    const ac = this.ac, b = ac.createBuffer(1, Math.floor(ac.sampleRate * len), ac.sampleRate), d = b.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / d.length);
    return (this.noises[len] = b);
  }
  // Noise through a filter at freq (sweeping to `sweep` over len s), starting `at` s from now.
  burst(len, freq, gain, type, sweep, at = 0, out = this.master) {
    const ac = this.ac, src = ac.createBufferSource(), f = ac.createBiquadFilter(), g = ac.createGain(), t = ac.currentTime + at;
    src.buffer = this.noise(len); f.type = type; f.frequency.setValueAtTime(freq, t);
    if (sweep) f.frequency.exponentialRampToValueAtTime(sweep, t + len);
    g.gain.value = gain;
    src.connect(f); f.connect(g); g.connect(out); src.start(t);
  }
  // An oscillator sweeping f0 to f1 over len s, starting `at` s from now, decaying from gain.
  tone(type, f0, f1, len, gain, at = 0, out = this.master) {
    const ac = this.ac, o = ac.createOscillator(), g = ac.createGain(), t = ac.currentTime + at;
    o.type = type; o.frequency.setValueAtTime(f0, t);
    if (f1 !== f0) o.frequency.exponentialRampToValueAtTime(f1, t + len);
    g.gain.setValueAtTime(gain, t); g.gain.exponentialRampToValueAtTime(0.001, t + len);
    o.connect(g); g.connect(out); o.start(t); o.stop(t + len);
  }
}

// ---- the game's one chip, and the calls main.js and hud.js already make, routed to it.
export const chip = new Chip();
export const unlock = () => chip.unlock();
// Sound on or off (on: true mutes); returns whether it is now muted. Music and sound effects go together.
export function mute(on = !chip.muted) { chip.setMuted(on); return chip.muted; }
// Whether one more capped voice may start at t (s) and play len s: at most cap at once, in ends (their end times).
export const VOICES = 8;
export function voice(ends, t, len, cap = VOICES) {
  for (let i = ends.length - 1; i >= 0; i--) if (ends[i] <= t) ends.splice(i, 1);
  if (ends.length >= cap) return false;
  ends.push(t + len);
  return true;
}
// The crowd's throw sounds and jingles share VOICES (own ones always play), so a crowd cannot flood the audio graph.
const playing = [], LEN = { throw: 0.18, splat: 0.25, avalanche: 1.6, jingle: 0.3 };
const ready = (kind, vol, own) => {
  if (chip.muted || !(vol > 0.02)) return false;
  chip.unlock();
  return !!chip.ac && !(kind in LEN && !own && !voice(playing, chip.ac.currentTime, LEN[kind]));
};
// The announcer's stings (hud.js), one per beat kind: square-wave chime notes [Hz, start s]; 'win' and 'blizzard' are SFX.
const STINGS = {
  topple: [[784, 0], [622.3, 0.12], [523.3, 0.24]], // G5 Eb5 C5: a Queen falls
  sleigh: [[1568, 0], [2093, 0.07], [1568, 0.14], [2093, 0.21]], // sleigh bells
  lead: [[659.3, 0], [987.8, 0.12]], // E5 B5
  match: [[784, 0], [784, 0.15], [1046.5, 0.3]], // G5 G5 C6
  final: [[880, 0], [659.3, 0.3], [880, 0.6], [659.3, 0.9]], // A5 E5 twice: the clock
};
export function sting(kind) {
  if (!STINGS[kind]) return chip.sfx(kind);
  try {
    if (ready('sting', 1, true)) for (const [f, at] of STINGS[kind]) chip.tone('square', f, f, 0.4, 0.15, at);
  } catch { /* no audio is fine */ }
}
// kind: 'throw' | 'splat' | 'avalanche' | 'ping', or a hit you caused: 'freeze' | 'wrap' | 'topple'; vol 0..1 (distance).
// own: your own throw's sound, never capped.
export function sound(kind, vol = 1, own = false) {
  if (ready(kind, vol, own)) chip.sfx(kind, vol);
}
// A bell at hz and its octave: a delivery spirit's arrival, or a step of the hit ladder (juice.js); own: never capped.
export function jingle(hz, vol = 1, own = false) {
  try {
    if (ready('jingle', vol, own)) { chip.tone('square', hz, hz, 0.3, 0.15 * vol); chip.tone('triangle', hz * 2, hz * 2, 0.2, 0.12 * vol, 0.03); }
  } catch { /* no audio is fine */ }
}
