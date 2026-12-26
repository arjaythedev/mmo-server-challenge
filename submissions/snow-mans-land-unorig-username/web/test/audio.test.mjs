import { test } from 'node:test';
import assert from 'node:assert/strict';

// A WebAudio stand-in that counts the nodes made and where each connects.
const made = [];
const param = () => ({ value: 1, setValueAtTime() {}, exponentialRampToValueAtTime() {} });
class FakeAC {
  constructor() { this.currentTime = 0; this.sampleRate = 8000; this.state = 'running'; this.destination = { name: 'out' }; }
  node(kind) { const n = { kind, to: null, gain: param(), frequency: param(), connect(x) { n.to = x; }, start() {}, stop() {} }; made.push(n); return n; }
  createGain() { return this.node('gain'); }
  createOscillator() { return this.node('osc'); }
  createBiquadFilter() { return this.node('filter'); }
  createBufferSource() { return this.node('src'); }
  createBuffer(_, len) { return { getChannelData: () => new Float32Array(len) }; }
}
globalThis.window = { AudioContext: FakeAC };
const { sound, jingle, sting, mute, voice, VOICES } = await import('../js/audio.js');

test('voice: at most cap at once; a voice that ended frees its place', () => {
  const ends = [];
  for (let i = 0; i < 3; i++) assert.equal(voice(ends, 0, 0.2, 3), true);
  assert.equal(voice(ends, 0.1, 0.2, 3), false);
  assert.equal(voice(ends, 0.2, 0.2, 3), true, 'the first three ended at 0.2');
  assert.equal(ends.length, 1);
});

test('audio: every voice goes through one master gain; a crowd\'s throws are capped, yours are not; M mutes', () => {
  sound('throw', 1);
  const master = made[0];
  assert.equal(master.to.name, 'out', 'the master gain is the only node on the output');
  assert.ok(made.slice(1).every((n) => n.to && n.to.name !== 'out'));
  made.length = 0;
  for (let i = 0; i < 50; i++) sound('throw', 1);
  assert.equal(made.length, (VOICES - 1) * 3, 'a burst is 3 nodes: only VOICES throws at once');
  made.length = 0;
  sound('splat', 1, true); jingle(880, 1, true);
  assert.equal(made.length, 3 + 4, 'your own splat and jingle always play');
  made.length = 0;
  sound('freeze'); sting('lead');
  assert.ok(made.length > 0, 'hits and stings are never capped');
  made.length = 0;
  sting('blizzard');
  assert.equal(made.length, 4 * 2 + 3, 'the blizzard sting: 4 chimes and one gust');
  assert.equal(mute(), true);
  assert.equal(master.gain.value, 0);
  made.length = 0;
  sound('topple'); sting('win'); sting('blizzard'); jingle(880, 1, true); sound('throw', 1, true);
  assert.equal(made.length, 0, 'muted: no nodes at all');
  assert.equal(mute(), false);
  assert.ok(master.gain.value > 0);
});

test('unlock: a gesture makes the context and resumes a suspended one, muted or not', async () => {
  let resumes = 0;
  globalThis.window.AudioContext = class extends FakeAC { // WebKit: suspended until a gesture resumes it
    constructor() { super(); this.state = 'suspended'; }
    resume() { resumes++; this.state = 'running'; return Promise.resolve(); }
  };
  const a = await import('../js/audio.js?unlock'); // a fresh module: no context yet
  made.length = 0;
  a.mute(true); // M before any sound
  a.unlock();
  assert.equal(resumes, 1, 'made and resumed inside the gesture');
  assert.equal(made[0].gain.value, 0, 'muted: the master gain starts at 0');
  a.unlock();
  assert.equal(resumes, 1, 'running: nothing to do');
  a.mute(false);
  assert.ok(made[0].gain.value > 0);
});

const { SONG, noteAt, Chip, SFX } = await import('../js/audio.js');
const CHANNELS = ['pulse', 'triangle', 'noise'];

test('SONG: a 16-bar loop at about 120 bpm; every channel fills the loop exactly', () => {
  assert.equal(SONG.beats, 64, '16 bars of 4/4');
  assert.ok(SONG.bpm >= 110 && SONG.bpm <= 130);
  for (const ch of CHANNELS) assert.equal(SONG[ch].reduce((s, [, len]) => s + len, 0), SONG.beats, ch);
});

test('noteAt is periodic over the loop length', () => {
  let notes = 0;
  for (const ch of CHANNELS) {
    for (let b = 0; b < SONG.beats; b += 0.5) {
      const n = noteAt(SONG, ch, b);
      assert.deepEqual(noteAt(SONG, ch, b + SONG.beats), n);
      assert.deepEqual(noteAt(SONG, ch, b + 3 * SONG.beats), n);
      assert.deepEqual(noteAt(SONG, ch, b - SONG.beats), n);
      if (n.freq) { notes++; assert.ok(n.freq > 20 && n.freq < 20000 && n.len > 0, `${ch} @${b}`); }
    }
  }
  assert.ok(notes > 100, 'it plays');
  assert.deepEqual(noteAt(SONG, 'pulse', 0.25), { freq: null, len: 0 }, 'no note starts off the grid');
});

test('every SFX name exists', () => {
  for (const n of ['throw', 'splat', 'wrap', 'freeze', 'topple', 'deliver', 'suit', 'crown', 'ping', 'win', 'blizzard', 'select']) {
    assert.equal(typeof SFX[n], 'function', n);
  }
});

test('mute silences music and sfx', () => {
  const started = [];
  globalThis.window.AudioContext = class extends FakeAC {
    node(kind) { const n = super.node(kind); n.start = () => started.push(n); return n; }
  };
  const chip = new Chip();
  chip.start();
  const music = chip.music;
  assert.ok(music && music.to === chip.master && chip.master.to.name === 'out', 'music runs through the master gain');
  assert.ok(started.some((n) => n.kind === 'osc' && n.to?.to === music), 'the loop starts at once');
  started.length = 0;
  chip.sfx('throw'); chip.sfx('select');
  assert.ok(started.some((n) => n.kind === 'osc'), 'unmuted: the select blip starts an oscillator');
  chip.setMuted(true);
  assert.equal(music.gain.value, 0);
  assert.equal(chip.master.gain.value, 0);
  started.length = 0;
  for (const n of Object.keys(SFX)) chip.sfx(n);
  chip.ac.currentTime += 5; chip.tick();
  assert.equal(started.length, 0, 'muted: no sfx and no music notes start');
  chip.setMuted(false);
  assert.ok(music.gain.value > 0 && chip.master.gain.value > 0);
  chip.ac.currentTime += 5; chip.tick();
  assert.ok(started.length > 0, 'unmuted: the loop plays on');
  clearInterval(chip.timer);
  globalThis.window.AudioContext = FakeAC;
});

test('no exception when AudioContext is undefined', () => {
  globalThis.window.AudioContext = undefined;
  const chip = new Chip();
  assert.doesNotThrow(() => { chip.start(); chip.sfx('throw'); chip.setMuted(true); chip.setMuted(false); chip.sfx('win'); chip.tick(); });
  assert.equal(chip.ac, null);
  assert.equal(chip.timer, null, 'no music timer without audio');
  globalThis.window.AudioContext = FakeAC;
});
