// The box nearby chat is typed in, the phone's speak print, and the margin's "Overheard". DOM and the little drawing they need;
// the rules are in chat.js. Desktop: Enter opens the box, Enter sends, Escape closes. Phone: the print beside sound and help opens it
// above the keyboard, with four stock lines.
import { CHAT_TEXT as T } from '../texts.js';
import { N } from '../art/ink.js';
import { barColour } from './says.js';

const $ = (s) => document.querySelector(s);

// A small paper slip with a tail, in ink: the speak print.
function drawPrint(c) {
  const dpr = window.devicePixelRatio || 1, S = 28;
  c.width = S * dpr; c.height = S * dpr; c.style.width = c.style.height = S + 'px';
  const x = c.getContext('2d'); x.scale(dpr, dpr);
  const P = N.P;
  x.fillStyle = P.paper; x.fillRect(4, 5, 20, 13); x.strokeStyle = P.ink; x.lineWidth = 2; x.strokeRect(4, 5, 20, 13);
  x.beginPath(); x.moveTo(9, 18); x.lineTo(8, 24); x.lineTo(15, 18); x.fillStyle = P.paper; x.fill(); x.stroke();
  x.fillStyle = P.paper; x.fillRect(10, 16.5, 5, 3);
  x.fillStyle = P.ink; for (const [a, b] of [[8, 9], [8, 13]]) x.fillRect(a, b, 12 - (b > 10 ? 4 : 0), 1.6);
}

// opts: { game, chat, touch, notice(text) }. Returns { open, close, isOpen, refresh }.
export function initSpeak({ game, chat, touch, notice }) {
  const form = $('#speak'), input = $('#speak-in'), heard = $('#l-heard'), print = $('#speak-btn');
  $('#speak-send').textContent = T.send;
  // on a phone the field comes first, with the stock lines under it (the panel rides above the keyboard, so the field stays in sight)
  const hint = touch ? T.placeholderTouch : T.placeholder;
  input.placeholder = hint; input.setAttribute('aria-label', T.placeholder);
  $('#speak-x').setAttribute('aria-label', T.close);
  const stock = $('#speak-stock');
  for (const line of T.stock) {
    const b = document.createElement('button'); b.type = 'button'; b.textContent = line; b.className = 'stock';
    b.addEventListener('click', () => { tell(chat.say(line)); close(); });
    stock.appendChild(b);
  }
  print.setAttribute('aria-label', T.speakButton); print.title = T.speakButton;
  drawPrint(print.querySelector('canvas'));

  const tell = (r) => { if (r === 'wait') notice(T.wait); else if (r === 'same') notice(T.same); };
  let opened = false;
  const open = () => {
    if (opened || !game.me.welcomed) return false;
    opened = true; form.classList.remove('hidden'); input.value = '';
    // after the key that opened it has been let go of; a phone's keyboard stays down until the field is tapped, so that the stock lines stay one tap
    if (!touch) setTimeout(() => input.focus(), 0);
    return true;
  };
  const close = () => { if (!opened) return; opened = false; form.classList.add('hidden'); input.blur(); input.value = ''; };
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const r = chat.say(input.value);
    tell(r);
    if (r === 'sent' || r === 'empty') close();
  });
  input.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.preventDefault(); close(); } });
  $('#speak-x').addEventListener('click', close);
  print.addEventListener('click', () => (opened ? close() : open()));

  // the phone's box rides above the keyboard
  const vv = window.visualViewport;
  if (vv) {
    const lift = () => form.style.setProperty('--kb', Math.max(0, window.innerHeight - vv.height - vv.offsetTop) + 'px');
    vv.addEventListener('resize', lift); vv.addEventListener('scroll', lift); lift();
  }

  // the switch, in the box and in the margin
  for (const b of document.querySelectorAll('.hide-others, #heard-sw')) b.addEventListener('click', () => chat.setHide(!chat.hide));

  // Overheard: the last five lines, each kept 40 s
  let shown = '';
  const refresh = () => {
    const now = game.now, lines = chat.recent(now);
    const sig = chat.hide + '|' + lines.map((l) => l.at + l.id).join();
    for (const b of document.querySelectorAll('.hide-others')) b.textContent = chat.hide ? T.showOthers : T.hideOthers;
    $('#heard-sw').textContent = chat.hide ? T.showShort : T.hideShort;
    if (sig === shown) return;
    shown = sig;
    const list = $('#heard-list');
    list.textContent = '';
    for (const l of lines) {
      const p = document.createElement('p'), b = document.createElement('b'), i = document.createElement('i');
      b.textContent = l.name; i.textContent = l.text;
      p.style.borderLeftColor = barColour(l.id, l.mine);
      p.append(b, ' ', i); list.appendChild(p);
    }
    heard.classList.toggle('hidden', !lines.length && !chat.hide);
  };
  chat.onChange = refresh;
  $('#heard-h').textContent = T.overheard;
  setInterval(refresh, 1000);
  refresh();
  return { open, close, isOpen: () => opened, refresh };
}
