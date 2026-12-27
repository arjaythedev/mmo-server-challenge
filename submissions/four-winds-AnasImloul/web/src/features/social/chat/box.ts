// The chat box (Enter): the channel tag (Tab or a click cycles Say, Clan, World; /s /c /w pick one), how many bytes
// are left, and a gentle wait when a channel is still cooling down.

import { clanOf } from '../../../content/fourwinds.js';
import type { Context } from '../../../core/context.js';
import { $, replay } from '../../../core/dom.js';
import type { Channel } from '../../../net/index.js';
import { CHANNEL_NAME, CHANNELS, type Chat } from '../model.js';

declare module '../../../core/commands.js' {
  interface GameCommands { chat: () => void }
}

const HINT: Record<Channel, string> = {
  say: 'Say something to ninjas nearby',
  clan: 'Tell your whole clan',
  world: 'Shout to the whole island',
};

export function installChatBox({ store, commands, input, interactions, game, bus }: Context, chat: Chat): void {
  const me = store.state.player, box = $<HTMLFormElement>('#chat'), field = $<HTMLInputElement>('#chat-input');
  const chan = $<HTMLButtonElement>('#chat-chan'), left = $('#chat-left');
  let channel: Channel = 'say';

  const count = (note?: string) => {
    const n = chat.max() - chat.bytes(chat.parse(field.value, channel).text);
    left.textContent = note ?? String(n);
    left.classList.toggle('full', !!note || n <= 0);
  };

  const pick = (c: Channel) => {
    channel = c;
    chan.dataset.chan = c;
    chan.textContent = CHANNEL_NAME[c];
    field.placeholder = HINT[c];
    count();
  };

  const open = () => {
    if (!me.joined) return;
    box.style.setProperty('--clan', clanOf(game, me.clan).colour);
    if (!box.hidden) { field.focus(); return; }
    input.release();
    box.hidden = false;
    $('#chatlog').classList.add('typing');
    field.focus();
    count();
  };

  const close = () => {
    box.hidden = true;
    field.value = '';
    field.blur();
    $('#chatlog').classList.remove('typing');
  };

  field.addEventListener('input', () => {
    const typed = chat.parse(field.value, channel);
    if (typed.channel !== channel && /\s$/.test(field.value.slice(0, field.value.length - typed.text.length))) {
      pick(typed.channel);
      field.value = typed.text;
    }
    const v = chat.clip(field.value.replace(/[\u0000-\u001f\u007f-\u009f]/g, ''));
    if (v !== field.value) field.value = v;
    count();
  });

  field.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Escape') { e.preventDefault(); close(); }
    else if (e.key === 'Tab') {
      e.preventDefault();
      pick(CHANNELS[(CHANNELS.indexOf(channel) + (e.shiftKey ? 2 : 1)) % 3]!);
    }
  });
  field.addEventListener('blur', () => { if (!field.value) setTimeout(() => { if (document.activeElement !== field && !field.value) close(); }, 120); });
  chan.addEventListener('pointerdown', (e) => e.preventDefault());
  chan.addEventListener('click', () => { pick(CHANNELS[(CHANNELS.indexOf(channel) + 1) % 3]!); field.focus(); });

  box.addEventListener('submit', (e) => {
    e.preventDefault();
    const { channel: c, text } = chat.parse(field.value.trim(), channel);
    if (!text.trim()) { close(); return; }
    const wait = chat.say(c, text);
    if (wait > 0) { count(`${Math.ceil(wait / 1000)}s`); replay(box, 'shake'); return; }
    close();
  });

  bus.on('social:slow', ({ what, wait }) => {
    if (box.hidden || what === 'emote' || what === 'rally') return;
    count(`${Math.ceil(wait / 1000)}s`);
  });

  commands.register('chat', open);

  /** While you type, the prompt over the action bar keeps quiet. */
  interactions.add({ order: 0, prompt: () => (box.hidden ? null : { html: '' }) });
}
