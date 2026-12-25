// The title and join screen: the four clans' ninjas parading over the title, your name (remembered), and the gate
// into the island. Joining hides it and shows the HUD.

import { spriteName } from '../../../content/fourwinds.js';
import type { Context } from '../../../core/context.js';
import { $ } from '../../../core/dom.js';
import { storage } from '../../../core/storage.js';
import { painterOf } from '../../../render/painter.js';
import { drawChar } from '../../../render/sprites.js';

const NAME_KEY = 'fourwinds.name';
const NAMES = ['Kaze', 'Hoshi', 'Raiden', 'Sora', 'Kumo', 'Yuki', 'Hana', 'Tora', 'Ren', 'Mizu', 'Hotaru', 'Akane'];

export function installJoin({ bus, server, store, game, render }: Context): void {
  const form = $<HTMLFormElement>('#join'), name = $<HTMLInputElement>('#join-name'), go = $<HTMLButtonElement>('#join-go');
  const status = $('#join-status'), parade = $<HTMLCanvasElement>('#join-parade');
  name.value = storage.get(NAME_KEY) ?? '';

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    if (!window.isSecureContext) {
      status.textContent = 'Use HTTPS or localhost to sign in securely.';
      return;
    }
    const n = name.value.trim().slice(0, 16) || `${NAMES[Math.floor(Math.random() * NAMES.length)]}${Math.floor(Math.random() * 90 + 10)}`;
    storage.set(NAME_KEY, n);
    name.value = n;
    name.blur();
    go.disabled = true;
    status.textContent = 'The winds carry you in...';
    server.connect(n);
  });

  bus.on('app:ready', () => { if (store.state.player.joined) return; form.hidden = false; name.focus(); });
  bus.on('player:joined', () => { form.hidden = true; $('#hud').hidden = false; });
  bus.on('net:closed', () => { go.disabled = false; status.textContent = ''; });

  render.onFrame(91, (now) => {
    if (form.hidden) return;
    const g = painterOf(parade), w = parade.width;
    g.imageSmoothingEnabled = false;
    g.clearRect(0, 0, w, parade.height);
    game.clans.forEach((c, i) => {
      const x = ((now / 28 + i * (w + 40) / 4) % (w + 40)) - 20, beat = Math.floor(now / 140) + i;
      g.fillStyle = 'rgb(0 0 0 / 0.35)';
      g.beginPath();
      g.ellipse(x, 36, 7, 2, 0, 0, Math.PI * 2);
      g.fill();
      drawChar(g, spriteName(c.sprite), x, 37 - (beat % 6 === 0 ? 2 : 0), 2, 'walk', beat, 2);
    });
  });
}
