// The chat log, bottom left: a channel tag on each line, clan lines in your clan's colour, world lines gold, every
// name in its clan's colour. Old lines fade; hovering over the log or typing brings them back.

import { clanOf } from '../../../content/fourwinds.js';
import type { Context } from '../../../core/context.js';
import { $, esc } from '../../../core/dom.js';
import { CHANNEL_NAME } from '../model.js';

const LINES = 9, OLD_MS = 22000;

export function installChatLog({ bus, game, store }: Context): void {
  const log = $('#chatlog'), me = store.state.player;

  const add = (html: string, cls: string, who: string | null) => {
    const p = document.createElement('p');
    p.className = `cl ${cls}`;
    p.innerHTML = html;
    if (who) p.style.setProperty('--who', who);
    p.style.setProperty('--clan', clanOf(game, me.clan).colour);
    log.append(p);
    while (log.children.length > LINES) log.firstChild?.remove();
    setTimeout(() => p.classList.add('old'), OLD_MS);
  };

  bus.on('social:line', ({ name, clan, channel, text, mine }) => {
    const tag = channel === 'say' ? '' : `<i>${CHANNEL_NAME[channel]}</i>`;
    add(`${tag}<b>${esc(name)}</b> <span class="cl-text">${esc(text)}</span>`, `${channel}${mine ? ' mine' : ''}`, clan >= 0 ? clanOf(game, clan).colour : null);
  });

  bus.on('social:slow', ({ what, wait }) => {
    if (what === 'emote') return;
    const s = Math.ceil(wait / 1000);
    add(what === 'rally' ? `Your rally horn needs ${s}s to recover` : `Easy there: the ${CHANNEL_NAME[what]} channel is open again in ${s}s`, 'note', null);
  });

  bus.on('player:joined', () => add(`Welcome to the island. <b>Enter</b> to talk, <b>Tab</b> switches Say, Clan and World.`, 'note', null));
}
