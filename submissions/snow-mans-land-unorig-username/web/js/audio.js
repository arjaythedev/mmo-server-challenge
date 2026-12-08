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
// kind: 'throw' | 'splat' | 'avalanche'; vol 0..1 (distance).
export function sound(kind, vol = 1) {
  try {
    ac ||= new (window.AudioContext || window.webkitAudioContext)();
    if (ac.state === 'suspended') ac.resume();
    if (!(vol > 0.02)) return;
    if (kind === 'throw') burst(0.18, 1800, 0.25 * vol, 'bandpass', 500);
    else if (kind === 'splat') burst(0.25, 700, 0.5 * vol, 'lowpass', 150);
    else if (kind === 'avalanche') { burst(1.6, 400, 0.9 * vol, 'lowpass', 60); burst(1.0, 120, 0.9 * vol, 'lowpass', 40); }
  } catch { /* no audio is fine */ }
}
