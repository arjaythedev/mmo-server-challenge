import { test } from 'node:test';
import assert from 'node:assert/strict';
import { titleScreen, TEAMS, blockLines, toast, toastText, cardLines, CARD_W, CARD_H, globeLines, GLOBE_W, GLOBE_GAP, wrapOn, nameArt, toastSpot, snapBy } from '../js/ui.js';
import { readFileSync } from 'node:fs';
import { stubContext } from './canvas-stub.mjs';
import { STAMPS } from '../js/stamps.js';
import { measure, GLYPH_H } from '../js/pixel/font.js';

// Just enough DOM for titleScreen. Hiding the title never moves focus here, as in Firefox (bug 570835): only blur() does.
function dom() {
  const doc = { createElement: (tag) => el(tag.toUpperCase()), getElementById: () => null };
  const el = (tagName) => ({
    tagName, value: '', textContent: '', style: {}, children: [], attrs: {},
    append(...c) { this.children.push(...c); }, setAttribute(k, v) { this.attrs[k] = v; },
    focus() { doc.activeElement = this; }, blur() { if (doc.activeElement === this) doc.activeElement = doc.body; },
  });
  doc.body = doc.activeElement = el('BODY');
  const found = {};
  const root = { hidden: false, innerHTML: '', querySelector: (s) => (found[s] ??= el(s === '#nm' ? 'INPUT' : 'DIV')) };
  globalThis.document = doc;
  return { doc, root };
}

test('title: Enter in the name field starts the game and leaves no input focused to swallow game keys', async () => {
  const { doc, root } = dom();
  const pick = titleScreen(root);
  const nm = root.querySelector('#nm');
  assert.equal(doc.activeElement, nm, 'the name field has focus on the title screen');
  nm.value = ' Lee88 ';
  nm.onkeydown({ key: 'Enter' });
  assert.deepEqual(await pick, { name: 'Lee88', team: null });
  assert.equal(root.hidden, true);
  assert.equal(doc.activeElement, doc.body);
});

test('title: the strip, the four ways and the keys keep their words in sibling hidden text, which shows if the art fails', () => {
  const { root } = dom();
  titleScreen(root);
  const sr = (cls) => new RegExp(`<canvas class="${cls}" aria-hidden="true"></canvas><span class="sr">([^<]*)</span>`).exec(root.innerHTML)?.[1];
  assert.equal(sr('strip'), 'Queen freezes Elf, Elf wraps Yeti, Yeti topples Queen');
  for (const w of ['Snowdown', 'Stuffed Stocking', 'Sleigh Ride', 'Snow Day']) assert.match(sr('ways'), new RegExp(`${w}:`));
  assert.match(sr('keys'), /WASD.*Space.*C: crown.*M: sound.*1-4/);
  assert.equal(sr('tag'), "No man's land? Snow man's land.");
  assert.equal(sr('tip'), 'Never eat the yellow snow.');
  assert.equal(sr('logo'), "Snow Man's Land");
  assert.doesNotMatch(root.innerHTML, /role="img"/, 'no canvas carries its words only in an aria-label');
  assert.match(readFileSync(new URL('../style.css', import.meta.url), 'utf8'), /canvas\[hidden\] \+ \.sr \{[^}]*position: static/, 'a hidden canvas shows its words');
  // The paint is flat colour: a team button shows its name and blurb, never a pattern the game doesn't draw.
  const blurbs = root.querySelector('.teams').children.map((b) => b.children[1].textContent);
  assert.deepEqual(blurbs, TEAMS.map((t) => `${t.name}. ${t.blurb}`));
  assert.doesNotMatch(root.innerHTML + blurbs, /stripes|chevrons|dots|rings/);
});

test('title: a team card is a button with its pixel art hidden from screen readers, its words in hidden text, its border in team colour', () => {
  const { root } = dom();
  titleScreen(root);
  for (const [i, b] of root.querySelector('.teams').children.entries()) {
    assert.equal(b.tagName, 'BUTTON');
    const [cv, sr] = b.children;
    assert.equal(cv.tagName, 'CANVAS');
    assert.equal(cv.attrs['aria-hidden'], 'true');
    assert.equal(sr.className, 'sr');
    assert.equal(b.style.borderColor, TEAMS[i].color);
  }
  assert.match(root.innerHTML, /<button class="play"><canvas aria-hidden="true"><\/canvas><span class="sr">Play<\/span><\/button>/);
});

test('cardLines: every team name and blurb fits the card, and every card is the same height', () => {
  for (const t of TEAMS) {
    const lines = cardLines(t);
    assert.equal(lines[0].text, t.name.toUpperCase());
    assert.equal(lines.slice(1).map((l) => l.text).join(' '), t.blurb.toUpperCase());
    for (const l of lines) assert.ok(l.x + measure(l.text) <= CARD_W, `${l.text} fits`);
    assert.ok(lines.at(-1).y + GLYPH_H < CARD_H);
  }
});

test('globeLines: every snow globe label fits its cell in two lines at most', () => {
  for (const [, label] of STAMPS) {
    const lines = globeLines(label);
    assert.ok(lines.length <= 2, label);
    for (const l of lines) assert.ok(measure(l) <= GLOBE_W - GLOBE_GAP, `${l}: ${GLOBE_GAP} px clear of the next globe's label`);
  }
});

test('title: picking a team presses its card only, and picking it again leaves it to the server', async () => {
  const { root } = dom();
  const pick = titleScreen(root, { team: 0 });
  const cards = root.querySelector('.teams').children;
  assert.deepEqual(cards.map((b) => b.attrs['aria-pressed']), ['true', 'false', 'false', 'false']);
  cards[3].onclick();
  assert.deepEqual(cards.map((b) => b.attrs['aria-pressed']), ['false', 'false', 'false', 'true']);
  cards[3].onclick();
  assert.deepEqual(cards.map((b) => b.attrs['aria-pressed']), ['false', 'false', 'false', 'false']);
  root.querySelector('.play').onclick();
  assert.deepEqual(await pick, { name: '', team: null });
});

test('title: the remembered name and team start filled in, and the shelf shows under Play', async () => {
  const { root } = dom();
  const pick = titleScreen(root, { name: 'Lee88', team: 2, shelf: '<div class="shelf">S</div>' });
  assert.match(root.innerHTML, /Play<\/span><\/button><div class="shelf">S<\/div>/);
  assert.equal(root.querySelector('#nm').value, 'Lee88');
  root.querySelector('#nm').onkeydown({ key: 'Enter' });
  assert.deepEqual(await pick, { name: 'Lee88', team: 2 });
});

test('blockLines: each win name is a head, and paragraphs get a gap so a wrapped line does not read as a new item', () => {
  const lines = blockLines([['Four ways to win', '#ffd447'], ['Snowdown: your Yetis topple enemy Queens 3 times.'], ['Snow Day: most snow painted.']], 120, true);
  assert.deepEqual(lines.map((l) => l.head), [null, 'SNOWDOWN:', null, null, 'SNOW DAY:', null]);
  assert.deepEqual(lines.map((l) => l.y), [0, 14, 24, 34, 48, 58], 'a wrapped line 10 px down, a new paragraph 14');
  assert.deepEqual(blockLines([['WASD or arrows: move.']], 250).map((l) => l.head), [null], 'no heads unless asked');
});

test('toast: sets the message for the HUD and the screen-reader node, and both clear when it expires', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const live = { textContent: '' };
  globalThis.document = { getElementById: (id) => (id === 'toast' ? live : null) };
  toast('Sound off (M)', 1500);
  assert.equal(toastText(), 'Sound off (M)');
  assert.equal(live.textContent, 'Sound off (M)', 'the aria-live node says it too');
  toast('Reconnected.');
  t.mock.timers.tick(1500);
  assert.equal(toastText(), 'Reconnected.', 'a newer toast restarts the timer');
  t.mock.timers.tick(2000);
  assert.equal(toastText(), '');
  assert.equal(live.textContent, '');
  delete globalThis.document;
  toast('No DOM', 10); // no document (tests, workers): no throw
  assert.equal(toastText(), 'No DOM');
  t.mock.timers.tick(10);
});

test('wrapOn: the record line breaks only at its separators, so a count stays with its noun', () => {
  const rec = '2/9 SNOW GLOBES · 0 TOPPLES · 2 PRESENTS · 1 WIN · BEST ROUND 181 PTS';
  const lines = wrapOn(rec, 5 * GLOBE_W + 8);
  assert.ok(lines.length >= 2);
  assert.equal(lines.join(' · '), rec);
  for (const l of lines) assert.ok(measure(l) <= 5 * GLOBE_W + 8, l);
  assert.ok(lines.every((l) => !/^\D/.test(l) || l.startsWith('BEST')), `each line starts on a count: ${lines.join(' / ')}`);
  assert.deepEqual(wrapOn('A VERY LONG PART HERE · B', 40), ['A VERY', 'LONG', 'PART', 'HERE', 'B'], 'a part wider than the line wraps at its spaces');
});

test('title: the name field is a real input over its pixel-font copy', () => {
  const { root } = dom();
  titleScreen(root);
  assert.match(root.innerHTML, /<div class="nm"><canvas class="nmart" aria-hidden="true"><\/canvas><input id="nm" type="text" maxlength="16"[^>]*aria-label="Your name">/);
  assert.deepEqual(nameArt('lee 88'), { text: 'LEE 88', color: '#12202b' });
  assert.equal(nameArt('').text, 'YOUR NAME', 'the placeholder in the pixel font too');
});

test('title: a team pick and keyboard focus never pass for a team colour, Yellow Snow included', () => {
  const css = readFileSync(new URL('../style.css', import.meta.url), 'utf8');
  const lum = (hex) => { const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
  const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
  const picked = /\.team\[aria-pressed=true\] \{([^}]*)\}/.exec(css)[1], focus = /\.team:focus-visible \{([^}]*)\}/.exec(css)[1];
  const rings = [...picked.matchAll(/0 0 0 \d+px (#[0-9a-f]{6})/gi)].map((m) => m[1]);
  assert.deepEqual(rings, ['#ffffff', '#12202b'], 'white then ink rings round the border');
  for (const t of TEAMS) assert.ok(Math.max(...rings.map((c) => ratio(c, t.color))) >= 3, `${t.name}: a ring stands 3:1 off its border`);
  assert.doesNotMatch(picked, /outline/, 'no outline: focus owns it');
  assert.match(focus, /outline: 3px dashed #12202b/, 'focus: a dashed ink ring, never the pick');
  assert.ok(ratio('#12202b', '#4f78a8') >= 3 && ratio('#12202b', '#ffffff') >= 3, 'focus reads on the sky and on its white backing');
});

test("title: the toast shows on the title in the HUD's pixel style, and goes when it expires", (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { root } = dom();
  const cv = { hidden: true, style: {}, width: 0, height: 0, getContext: () => stubContext() };
  const qs = root.querySelector;
  root.querySelector = (s) => (s === '.ttoast' ? cv : qs(s));
  titleScreen(root);
  assert.match(root.innerHTML, /<canvas class="ttoast" aria-hidden="true" hidden><\/canvas>/);
  toast('Sound off (M)', 1500);
  assert.equal(cv.hidden, false, 'shown over the title');
  assert.ok(cv.width >= measure('SOUND OFF (M)') + 8, `sized to the text: ${cv.width}`);
  t.mock.timers.tick(1500);
  assert.equal(cv.hidden, true, 'gone when it expires');
  root.hidden = true;
  toast('In game', 10);
  assert.equal(cv.hidden, true, 'not once the title is gone: the HUD draws it');
  t.mock.timers.tick(10);
});

test('toastSpot: under the shorter column, centred on it, clear of both, inside the screen, on whole device pixels', () => {
  const rect = (left, top, width, height) => ({ left, top, width, height, right: left + width, bottom: top + height });
  const scr = rect(64.5, 60, 1150, 600), cols = [rect(100.3, 70, 530, 556), rect(655.7, 72, 530, 528)]; // the 1280x800 title: the right column ends higher
  for (const dpr of [1, 2]) {
    const { left, top } = toastSpot(cols, scr, 162, 26, dpr), x = scr.left + left, y = scr.top + top;
    assert.ok(y >= cols[1].bottom + 8 - 1 / dpr && y + 26 <= scr.bottom, `${dpr}: under the right column: ${y}`);
    assert.ok(Math.abs(x + 81 - (cols[1].left + 265)) <= 1, `${dpr}: centred on it: ${x}`);
    assert.ok(x >= cols[1].left, `${dpr}: clear of the left column`);
    assert.equal((x * dpr) % 1, 0, `${dpr}: whole device pixels: ${x}`);
  }
  const low = toastSpot([rect(100, 70, 530, 590)], scr, 162, 26).top + scr.top;
  assert.ok(low + 26 <= scr.bottom - 4, 'held on screen');
  assert.equal(snapBy(10.5, 2), 0);
  assert.equal(snapBy(10.25, 2), 0.25);
  assert.equal(10.4 + snapBy(10.4, 1), 10);
});
