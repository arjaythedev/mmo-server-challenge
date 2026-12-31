const notes = {
  forge: [110, 165, 220],
  moonwake: [330, 494, 659],
  gangway: [392, 294],
  salvo: [115,62],
  pulse: [233,83],
  deal: [392, 466],
  guard: [196, 294],
  stamp: [392, 587, 784],
  win: [392, 494, 587, 784],
  loss: [311, 294, 196],
  low: [294],
  middle: [370],
  high: [440],
  firefly: [784, 988],
  wheel: [147, 220],
  whistle: [294, 370, 440, 587],
};
let ctx,
  enabled = true;
try {
  enabled = localStorage.getItem("packet-table-sound") !== "off";
} catch {}
export function soundEnabled() {
  return enabled;
}
export function cue(name) {
  if (
    !enabled ||
    !window.AudioContext ||
    !navigator.userActivation?.hasBeenActive
  )
    return;
  ctx ||= new AudioContext();
  if (ctx.state === "suspended") ctx.resume().catch(() => {});
  notes[name].forEach((hz, i) => {
    const time = ctx.currentTime + i * 0.055,
      bell = ctx.createOscillator(),
      volume = ctx.createGain();
    bell.type = "triangle";
    bell.frequency.value = hz;
    volume.gain.setValueAtTime(0.0001, time);
    volume.gain.exponentialRampToValueAtTime(0.028, time + 0.008);
    volume.gain.exponentialRampToValueAtTime(0.0001, time + 0.24);
    bell.connect(volume);
    volume.connect(ctx.destination);
    bell.start(time);
    bell.stop(time + 0.25);
  });
}
for (const toggle of document.querySelectorAll(".soundSetting")) {
  toggle.checked = enabled;
  toggle.onchange = () => {
    enabled = toggle.checked;
    document
      .querySelectorAll(".soundSetting")
      .forEach((other) => (other.checked = enabled));
    try {
      localStorage.setItem("packet-table-sound", enabled ? "on" : "off");
    } catch {}
    if (enabled) cue("deal");
  };
}
