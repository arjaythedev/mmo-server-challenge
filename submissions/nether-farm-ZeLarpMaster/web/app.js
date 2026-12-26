// The Nether's Farm, browser client: wires the pieces together and runs the loop.
//
//   net.js     the wire (frames, WebSocket)         world.js   constants, places, terrain
//   farm.js    protocol 2, tiles, bag               game.js    the whole state and its rules (no DOM)
//   goals.js   the current goal                     texts.js   every word the player reads, every name
//   input.js   keys, mouse, touch -> intentions     sound.js   WebAudio, driven by the game's events
//   view.js, hud.js, index.html, style.css          the drawing and the interface: what a style replaces
import { Conn } from './net.js';
import { Game } from './game.js';
import * as world from './world.js';
import * as view from './view.js';
import * as hud from './hud.js';
import * as sound from './sound.js';
import * as T from './texts.js';
import { initInput } from './input.js';
import { Chat } from './chat.js';
import { News } from './news.js';
import { initSpeak } from './ui/speak.js';

const $ = (s) => document.querySelector(s);
const touch = (window.matchMedia && matchMedia('(pointer: coarse)').matches) || 'ontouchstart' in window;

const cleanName = (s) => s.replace(/[^A-Za-z0-9 _.-]/g, '').trim().slice(0, 16) || 'Gravedigger';

let game;
const conn = new Conn(new Map(), {
  onopen: () => game.hello(cleanName($('#join-name').value)),
  onclose: (was) => {
    if (!was) { $('#join-err').textContent = T.UI.join.error; return; }
    $('#gone').classList.remove('hidden');
  },
});
game = new Game({ send: (f) => conn.send(f) });
conn.handlers = game.handlers();
game.on('welcome', () => $('#join').classList.add('hidden'));

function boot() {
  $('#join-title').textContent = T.UI.join.title; $('#join-tag').textContent = T.UI.join.tag;
  $('#join-name').placeholder = T.UI.join.name; $('#join-go').textContent = T.UI.join.button;
  $('#gone-why').textContent = T.UI.join.gone; $('#reconnect').textContent = T.UI.join.reconnect;
  $('#reconnect').addEventListener('click', () => location.reload());
  try { $('#join-name').value = localStorage.getItem('nf-name') || ''; } catch (e) { /* private mode */ }
  view.init($('#scene'), game);
  const toggleMute = () => { const off = sound.toggleMute(); hud.soundChanged(off); hud.notice(off ? T.UI.soundOff : T.UI.soundOn); };
  hud.init(game, { touch, sound: { toggleMute } });
  sound.listen(game);
  let store = null; try { store = localStorage; } catch (e) { /* private mode */ }
  const chat = new Chat(game, store);
  const news = new News(game);
  const speak = initSpeak({ game, chat, touch, notice: (t) => hud.notice(t) });
  initInput({ game, canvas: $('#scene'), view, hud, sound: { unlock: sound.unlock, toggleMute }, els: { stick: $('#stick'), action: $('#action') }, chat, speak });
  window.addEventListener('resize', view.resize);
  $('#join-form').addEventListener('submit', (e) => {
    e.preventDefault();
    sound.unlock();
    try { localStorage.setItem('nf-name', cleanName($('#join-name').value)); } catch (err) { /* private mode */ }
    $('#join-err').textContent = '';
    conn.connect();
  });
  world.loadTerrain();
  let last = 0;
  const loop = (now) => {
    const dt = Math.min(0.1, Math.max(0.001, (now - (last || now - 16)) / 1000));
    last = now;
    game.update(now, dt);
    news.frame(now);
    view.frame(game, dt);
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
}
boot();

// For the test harness and the playtest recorder (dev/browser/nf-adapter.js reads this and nothing else).
globalThis.__nf = {
  game, me: game.me, farm: game.farm, ents: game.others, hot: game.blessing, net: game.net, conn,
  get tool() { return game.tool; }, toScreen: view.toScreen, frameCost: view.cost,
};
