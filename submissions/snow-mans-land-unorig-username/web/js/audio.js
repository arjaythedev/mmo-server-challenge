// Synthesized sounds (WebAudio, no files). Browsers start the context only after a gesture; the title click is one.
let ac = null;
const noise = (len) => {
  const b = ac.createBuffer(1, Math.floor(ac.sampleRate * len), ac.sampleRate), d = b.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / d.length);
  return b;
};
function burst(len, freq, gain, type, sweep) {
  const src = ac.createBufferSource(), f = ac.createBiquadFilter(), g = ac.createGain();
  src.buffer = noise(len); f.type = type; f.frequency.setValueAtTime(freq, ac.currentTime);
  if (sweep) f.frequency.exponentialRampToValueAtTime(sweep, ac.currentTime + len);
  g.gain.value = gain;
  src.connect(f); f.connect(g); g.connect(ac.destination); src.start();
}
// An oscillator sweeping f0 to f1 over len s, starting `at` s from now, decaying from gain.
function tone(type, f0, f1, len, gain, at = 0) {
  const o = ac.createOscillator(), g = ac.createGain(), t = ac.currentTime + at;
  o.type = type; o.frequency.setValueAtTime(f0, t);
  if (f1 !== f0) o.frequency.exponentialRampToValueAtTime(f1, t + len);
  g.gain.setValueAtTime(gain, t); g.gain.exponentialRampToValueAtTime(0.001, t + len);
  o.connect(g); g.connect(ac.destination); o.start(t); o.stop(t + len);
}
// kind: 'throw' | 'splat' | 'avalanche', or a hit you caused: 'freeze' | 'wrap' | 'topple' (played at full volume); vol 0..1 (distance).
export function sound(kind, vol = 1) {
  try {
    ac ||= new (window.AudioContext || window.webkitAudioContext)();
    if (ac.state === 'suspended') ac.resume();
    if (!(vol > 0.02)) return;
    if (kind === 'throw') burst(0.18, 1800, 0.25 * vol, 'bandpass', 500);
    else if (kind === 'splat') burst(0.25, 700, 0.5 * vol, 'lowpass', 150);
    else if (kind === 'avalanche') { burst(1.6, 400, 0.9 * vol, 'lowpass', 60); burst(1.0, 120, 0.9 * vol, 'lowpass', 40); }
    else if (kind === 'freeze') { tone('triangle', 1800, 2400, 0.06, 0.5 * vol); burst(0.08, 4000, 0.5 * vol, 'highpass'); }
    else if (kind === 'wrap') { burst(0.12, 3000, 0.6 * vol, 'bandpass'); tone('sine', 1320, 1320, 0.3, 0.4 * vol); }
    else if (kind === 'topple') { tone('sine', 160, 50, 0.4, 0.8 * vol); [1046.5, 1318.5, 1568].forEach((f, i) => tone('sine', f, f, 0.6, 0.35 * vol, 0.4 + i * 0.07)); } // bells C6, E6, G6
  } catch { /* no audio is fine */ }
}
