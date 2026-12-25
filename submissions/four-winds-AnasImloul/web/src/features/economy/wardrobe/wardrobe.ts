// The wardrobe (C): what you own, tried on in a big live mirror before you wear it. Wear sends the outfit and the pet.

import { ownsOutfit, spriteName } from '../../../content/fourwinds.js';
import type { Context } from '../../../core/context.js';
import { $, $$, esc } from '../../../core/dom.js';
import { charName } from '../../../render/sprites.js';
import { charCanvas, petCanvas } from '../previews.js';
import { pretty, rarityTag } from '../model.js';

declare module '../../../ui/panels.js' {
  interface GamePanels { wardrobe: void }
}

declare module '../../../core/commands.js' {
  interface GameCommands {
    /** Opens or closes the wardrobe. */
    wardrobe: () => void;
  }
}

export function installWardrobe({ bus, server, store, game, ui, commands }: Context): void {
  const me = store.state.player;
  const mirror = $<HTMLCanvasElement>('#wardrobe-mirror'), name = $('#wardrobe-name'), wear = $<HTMLButtonElement>('#wardrobe-wear');
  const outfits = $('#wardrobe-outfits'), pets = $('#wardrobe-pets');
  let outfit = 0, pet = -1, asked = false;

  const sprite = (id: number) => charName(spriteName(game.outfits[id]?.sprite ?? game.outfits[0]!.sprite));
  const petName = (id: number) => (id >= 0 ? spriteName(game.pets[id]?.sprite ?? '') : '');

  const show = () => {
    mirror.dataset['char'] = sprite(outfit);
    if (pet >= 0) mirror.dataset['pet'] = petName(pet);
    else delete mirror.dataset['pet'];
    const o = game.outfits[outfit], p = pet >= 0 ? game.pets[pet] : undefined;
    name.innerHTML = `${esc(o ? pretty(o.sprite) : '')}${o && o.clan === undefined ? `<br><small>${rarityTag(o.rarity)}</small>` : ''}${p ? `<br><small>with ${esc(pretty(p.sprite))} (${rarityTag(p.rarity)})</small>` : ''}`;
    const same = outfit === me.outfit && pet === me.pet;
    wear.disabled = same;
    wear.textContent = same ? 'Wearing' : 'Wear';
    for (const c of $$('[data-outfit]', outfits)) c.classList.toggle('on', Number(c.dataset['outfit']) === outfit);
    for (const c of $$('[data-pet-id]', pets)) c.classList.toggle('on', Number(c.dataset['petId']) === pet);
  };

  const fill = () => {
    outfits.innerHTML = game.outfits.filter((o) => ownsOutfit(me.outfits, o.id) || o.id === me.outfit).map((o) =>
      `<button type="button" class="wardrobe-cell r${o.rarity}${o.id === me.outfit ? ' worn' : ''}" data-outfit="${o.id}" title="${esc(pretty(o.sprite))}">${charCanvas(charName(spriteName(o.sprite)), 32)}</button>`).join('');
    const owned = game.pets.filter((p) => (me.pets >> p.id) & 1);
    pets.innerHTML = `<button type="button" class="wardrobe-cell wardrobe-none${me.pet < 0 ? ' worn' : ''}" data-pet-id="-1">No pet</button>` + owned.map((p) =>
      `<button type="button" class="wardrobe-cell r${p.rarity}${p.id === me.pet ? ' worn' : ''}" data-pet-id="${p.id}" title="${esc(pretty(p.sprite))}">${petCanvas(spriteName(p.sprite), 32)}</button>`).join('');
    show();
  };

  ui.panels.register({ id: 'wardrobe', open: () => { outfit = me.outfit; pet = me.pet; fill(); } });
  commands.register('wardrobe', () => ui.panels.toggle('wardrobe'));

  outfits.addEventListener('click', (e) => {
    const c = (e.target as Element).closest<HTMLElement>('[data-outfit]');
    if (c) { outfit = Number(c.dataset['outfit']); show(); }
  });
  pets.addEventListener('click', (e) => {
    const c = (e.target as Element).closest<HTMLElement>('[data-pet-id]');
    if (c) { pet = Number(c.dataset['petId']); show(); }
  });
  wear.addEventListener('click', () => { asked = true; server.wear(outfit, pet); });
  $('#wardrobe-shop').addEventListener('click', () => ui.panels.open('shop', 'outfits'));

  bus.on('player:profile', ({ first }) => {
    if (first || !ui.panels.isOpen('wardrobe')) return;
    const worn = me.outfit === outfit && me.pet === pet;
    fill();
    if (!worn || !asked) return;
    asked = false;
    bus.emit('economy:worn');
    ui.notify.toast('Looking sharp. Everyone sees the new look.', 'gold');
  });
  server.onReject('wear', (r) => {
    if (r !== 'owned' && r !== 'need-item' && r !== 'bad-input') return false;
    ui.notify.toast('That is not in your wardrobe yet. The shop sells it.', 'bad');
    return true;
  });
}
