// Talking: chat on three channels (Enter; Tab switches Say, Clan and World), bubbles over heads, the emote wheel (G),
// the clan rally ping (X) with its beacon and edge arrows, and the news feed of KOs, bounties, raids and duels.

import { relativeTo } from '../../core/assets.js';
import { feature } from '../../core/context.js';
import { installChatBox } from './chat/box.js';
import { installChatLog } from './chat/log.js';
import { CUES } from './cues.js';
import { installWheel } from './emotes/wheel.js';
import { initialRally, installSocial } from './model.js';
import { installNews } from './news/news.js';
import { installHeads } from './world/heads.js';
import { installRally } from './world/rally.js';

export type { RallyPing, RallyState } from './model.js';

const own = relativeTo(import.meta.url);

export default feature({
  name: 'social',
  markup: {
    chatlog: own.html('chat/log.html'), chat: own.html('chat/box.html'),
    news: own.html('news/news.html'), 'emote-wheel': own.html('emotes/wheel.html'),
  },
  styles: [own.css('chat/log.css'), own.css('chat/box.css'), own.css('news/news.css'), own.css('emotes/wheel.css')],
  state: () => ({ rally: initialRally() }),
  cues: CUES,
  install(ctx) {
    const chat = installSocial(ctx);
    installChatLog(ctx);
    installChatBox(ctx, chat);
    installWheel(ctx);
    installNews(ctx);
    installHeads(ctx);
    installRally(ctx, chat);
  },
});
