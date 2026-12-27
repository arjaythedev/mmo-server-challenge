// Four Winds' browser client. This builds the shared services, installs the features in FEATURES and runs the frame
// loop; everything the game does lives in a feature (features/*), and a feature taken out of the list simply isn't
// there. docs/ARCHITECTURE.md describes how the pieces fit.

import { installCues } from './audio/cues.js';
import { Music, type Track } from './audio/music.js';
import { Sfx, sfxBank } from './audio/sfx.js';
import type { Game } from './content/fourwinds.js';
import { rejectText } from './content/rejects.js';
import { json, relativeTo, type Asset } from './core/assets.js';
import { Commands, type CommandName } from './core/commands.js';
import type { Context, Feature } from './core/context.js';
import { $, esc } from './core/dom.js';
import { Bus } from './core/events.js';
import { Interactions } from './core/interactions.js';
import { Store } from './core/store.js';
import { CTL, Input, type InputAction } from './input/input.js';
import { createServer } from './net/index.js';
import { Fx } from './render/fx.js';
import { Floaters } from './render/labels.js';
import { PostFx, SHADER_SOURCES } from './render/postfx/index.js';
import { Renderer } from './render/renderer.js';
import { marksArt, useMarks, useTextSize } from './render/worldtext.js';
import { PrefStore } from './settings/prefs.js';
import { Bindings } from './input/bindings.js';
import { Notify } from './ui/notify.js';
import { Panels } from './ui/panels.js';
import { mountAll } from './ui/markup.js';
import { Tooltip } from './ui/tooltip.js';
import { cameraOn, fit, loadIsland } from './boot.js';

import bamboo from './features/bamboo/index.js';
import clan from './features/clan/index.js';
import combat from './features/combat/index.js';
import leap from './features/leap/index.js';
import koi from './features/koi/index.js';
import standings from './features/standings/index.js';
import drums from './features/drums/index.js';
import duel from './features/duel/index.js';
import economy from './features/economy/index.js';
import feel from './features/feel/index.js';
import hud from './features/hud/index.js';
import layers from './features/layers/index.js';
import map from './features/map/index.js';
import menu from './features/menu/index.js';
import mobs from './features/mobs/index.js';
import movement from './features/movement/index.js';
import ninja from './features/ninja/index.js';
import ninjas from './features/ninjas/index.js';
import player from './features/player/index.js';
import quests from './features/quests/index.js';
import raid from './features/raid/index.js';
import shrine from './features/shrine/index.js';
import shuriken from './features/shuriken/index.js';
import social from './features/social/index.js';
import terrain from './features/terrain/index.js';
import war from './features/war/index.js';

/** The game, feature by feature. Order matters only where two features add to the same frame stage at the same order. */
const ALL: Feature<Record<string, Asset<unknown>>>[] = [
  terrain, player, movement, ninjas, mobs, combat, shrine, war, raid, economy, quests, clan, shuriken, bamboo, drums, koi, leap, standings, social, duel, layers, feel, map, hud, menu, ninja,
] as Feature<Record<string, Asset<unknown>>>[];

/** ?without=quests,duel leaves those features out: each one must come out without breaking the rest (docs/ARCHITECTURE.md). */
const WITHOUT = new Set((new URLSearchParams(location.search).get('without') ?? '').split(',').filter(Boolean));
const FEATURES = ALL.filter((f) => !WITHOUT.has(f.name));

const CORE = { game: json<Game>('data/fourwinds.json'), ...marksArt, shaders: SHADER_SOURCES };

/** One of the shared kit's stylesheets (ui/styles/). */
const kit = (name: string) => relativeTo(import.meta.url).css(`ui/styles/${name}.css`);

/** The stylesheets every feature shares, in cascade order, after the two index.html links (ui-art.css and tokens.css). */
const STYLES = [kit('shared'), kit('touch'), kit('sheet'), kit('controls'), kit('parts'), kit('detail'), kit('screens'), kit('small-screens')];

/** Actions that work before you're in the world. */
const ALWAYS = new Set<InputAction>(['debug', 'close', 'help']);

declare module './core/events.js' {
  interface GameEvents {
    /** Everything is installed and the island is loaded: the game can start (the join screen shows). */
    'app:ready': void;
    /** The screen turned out to be a touch screen: controls show as buttons, not keys. */
    'ui:touch': void;
    /** The window or the HUD's pixel size changed. */
    'view:resized': { hudPx: boolean; padPx: boolean };
  }
}

declare module './core/commands.js' {
  interface GameCommands {
    /** Shows the game menu (features/menu). */
    menu: () => void;
    close: () => void;
    debug: () => void;
    zoomIn: () => void;
    zoomOut: () => void;
    /** Whether sound is off. */
    'audio.muted': () => boolean;
    'audio.mute': (on: boolean) => void;
    /** Plays a music track, cross-fading from the one playing (null: silence). */
    'audio.music': (track: Track | null) => void;
  }
}

/** Every asset the features ask for, each file fetched once however many features want it. */
async function loadFeatureAssets(features: readonly Feature<Record<string, Asset<unknown>>>[]): Promise<Record<string, unknown>[]> {
  const cache = new Map<string, Promise<unknown>>();
  const get = (a: Asset<unknown>) => { let p = cache.get(a.path); if (!p) cache.set(a.path, (p = a.load())); return p; };
  return Promise.all(features.map(async (f) => {
    const entries = Object.entries(f.assets ?? {});
    const loaded = await Promise.all(entries.map(([, a]) => get(a)));
    return Object.fromEntries(entries.map(([k], i) => [k, loaded[i]]));
  }));
}

/** Adds the stylesheets to the page in order, each file once, and resolves once all have loaded. */
function loadStyles(sheets: readonly Asset<void>[]): Promise<unknown> {
  const seen = new Set<string>();
  return Promise.all(sheets.filter((s) => !seen.has(s.path) && seen.add(s.path)).map((s) => s.load()));
}

/** Every feature's markup by slot. */
async function loadMarkup(features: readonly Feature<Record<string, Asset<unknown>>>[]): Promise<Map<string, string>> {
  const parts = features.flatMap((f) => Object.entries(f.markup ?? {}));
  const loaded = await Promise.all(parts.map(([, a]) => a.load()));
  return new Map(parts.map(([slot], i) => [slot, loaded[i]!]));
}

async function start(): Promise<void> {
  const prefs = new PrefStore(), bindings = new Bindings(prefs);
  const canvas = $<HTMLCanvasElement>('#world'), bus = new Bus(), commands = new Commands(), store = new Store();
  for (const f of ALL) if (f.state) store.init(f.state());
  let ctx: Context, perFeature: Record<string, unknown>[];
  try {
    const [terrain, a, fa, markup] = await Promise.all([loadIsland(), Promise.all(Object.entries(CORE).map(async ([k, v]) => [k, await v.load()] as const)).then((e) => Object.fromEntries(e) as { [K in keyof typeof CORE]: (typeof CORE)[K] extends Asset<infer T> ? T : never }), loadFeatureAssets(FEATURES), loadMarkup(FEATURES), loadStyles([...STYLES, ...FEATURES.flatMap((f) => f.styles ?? [])])]);
    perFeature = fa;
    mountAll(markup);
    useMarks(a.markSheet, a.marks);
    useTextSize({ basePx: () => prefs.tpxBase, larger: () => prefs.get('largeText') });
    const effects = new Fx(), render = new Renderer(canvas, new PostFx($<HTMLCanvasElement>('#fx')), cameraOn(store, prefs)), panels = new Panels(bus);
    addEventListener('resize', () => fit(render, bus, prefs));
    render.clock(effects);
    render.postfx.use(a.shaders);
    const input = new Input(canvas, {
      action: (name) => { if (store.state.player.joined || ALWAYS.has(name)) { if (commands.has(name as CommandName)) (commands.run as (n: string) => void)(name); } },
      steer: () => bus.emit('input:steer'),
      touch: () => touchMode(),
    }, bindings);
    const touchMode = () => { document.body.classList.add('touch'); bus.emit('ui:touch'); };
    if (input.touch) touchMode();
    ctx = {
      bus, commands, store, game: a.game, render, effects, input, prefs, bindings,
      interactions: new Interactions(),
      server: createServer(bus),
      floaters: new Floaters(),
      world: { terrain, usable: (l) => (((terrain.free | ((store.state.player.learnt & 3) << 2)) >> l) & 1) === 1 },
      ui: {
        notify: new Notify(prefs, panels), panels, tips: new Tooltip(),
        ctl: (key, tap) => (input.touch ? tap : `<kbd>${esc(CTL[key] ? bindings.cap(CTL[key]) : key)}</kbd>`),
      },
    };
  } catch (e) {
    $('#status').textContent = `Could not load the island: ${(e as Error).message}`;
    return;
  }

  ctx.floaters.install(ctx.render);
  core(ctx);
  FEATURES.forEach((f, i) => f.install(ctx, perFeature[i] as never));
  sound(ctx);

  ctx.bus.on('net:closed', () => { $('#gone').hidden = false; });
  prefs.apply();
  void bindings.readLayout().then(() => ctx.bus.emit('prefs:layout'));
  $('#status').remove();
  ctx.bus.emit('app:ready');
  fit(ctx.render, ctx.bus, prefs);
  const frame = (now: number) => {
    ctx.input.poll();
    ctx.render.draw(now);
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}

/** The commands that belong to the game as a whole rather than to a feature. */
function core({ commands, render, ui, bus }: Context): void {
  bus.on('ui:closed', () => queueMicrotask(() => ui.notify.resume()));
  bus.on('net:rejected', ({ reason, handled }) => { if (!handled) ui.notify.toast(rejectText(reason), 'bad'); });
  commands.register('close', () => { if (ui.panels.current) ui.panels.close(); else commands.run('menu'); });
  commands.register('debug', () => { render.debug = !render.debug; });
  commands.register('zoomIn', () => render.zoomBy(1));
  commands.register('zoomOut', () => render.zoomBy(-1));
}

/** The sound effects and the music: the cues every feature declares, the volumes the settings hold. */
function sound(ctx: Context): void {
  const { prefs, commands, bus, store } = ctx;
  const sfx = new Sfx(() => { const m = store.state.movement; return [m.to[0], m.to[1]]; }), music = new Music();
  sfxBank.load().then((bank) => sfx.use(bank)).catch(() => {});
  const volumes = () => { sfx.setVolume(prefs.get('volume')); music.setVolume(prefs.get('volume') * prefs.get('music')); };
  volumes();
  music.mute(sfx.muted);
  prefs.on((k) => { if (k === 'volume' || k === 'music') volumes(); });
  commands.register('audio.muted', () => sfx.muted);
  commands.register('audio.mute', (on) => { if (sfx.muted !== on) sfx.toggle(); music.mute(on); });
  commands.register('audio.music', (track) => music.play(track));
  installCues(bus, sfx, FEATURES.flatMap((f) => (f.cues ? [f.cues] : [])));
}

void start();
