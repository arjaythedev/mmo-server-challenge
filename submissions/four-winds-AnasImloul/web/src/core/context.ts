// What every feature is handed when it's installed: the game's shared services. A feature reaches the rest of the game
// only through these. It never imports another feature.

import type { Cues } from '../audio/cues.js';
import type { Game } from '../content/fourwinds.js';
import type { Bindings } from '../input/bindings.js';
import type { Input } from '../input/input.js';
import type { Server } from '../net/index.js';
import type { Fx } from '../render/fx.js';
import type { Floaters } from '../render/labels.js';
import type { Renderer } from '../render/renderer.js';
import type { Notify } from '../ui/notify.js';
import type { Panels } from '../ui/panels.js';
import type { Tooltip } from '../ui/tooltip.js';
import type { PrefStore } from '../settings/prefs.js';
import type { Terrain } from '../world/terrain/map.js';
import type { Asset } from './assets.js';
import type { Commands } from './commands.js';
import type { GameState, Store } from './store.js';
import type { Bus } from './events.js';
import type { Interactions } from './interactions.js';

export interface WorldServices {
  /** The island as data (world/terrain): each cell's layers (mask) and the free layers. */
  terrain: Terrain;
  /** Whether you may walk on a layer: a free one (on foot, rooftops), or one a scroll you learnt opens. */
  usable(layer: number): boolean;
}

export interface UiServices {
  notify: Notify;
  panels: Panels;
  tips: Tooltip;
  /** Words for a control in a prompt: the key as bound on a keyboard, or `tap` on a touch screen. */
  ctl(key: string, tap: string): string;
}

export interface Context {
  readonly bus: Bus;
  readonly commands: Commands;
  readonly interactions: Interactions;
  readonly server: Server;
  readonly store: Store;
  /** The game's tables (data/fourwinds.json). */
  readonly game: Game;
  readonly world: WorldServices;
  readonly render: Renderer;
  readonly effects: Fx;
  readonly floaters: Floaters;
  readonly input: Input;
  /** The player's settings (settings/prefs.ts). */
  readonly prefs: PrefStore;
  /** Which key does what (input/bindings.ts). */
  readonly bindings: Bindings;
  readonly ui: UiServices;
}

/** A feature: what it needs loaded before it starts, and how it plugs itself into the game. */
export interface Feature<A extends Record<string, Asset<unknown>> = Record<string, never>> {
  readonly name: string;
  readonly assets?: A;
  /** The feature's markup by slot (ui/markup.ts): html('html/<feature>/<part>.html') for each part of the page it owns. */
  readonly markup?: Record<string, Asset<string>>;
  /** The feature's state slices at their initial values (core/store.ts); they exist even when the feature is left out. */
  readonly state?: () => Partial<GameState>;
  /** Which sound plays for which of its events (audio/cues.ts). */
  readonly cues?: Cues;
  /** The feature's stylesheets (css()), in cascade order. They load after the shared ones, feature by feature. */
  readonly styles?: readonly Asset<void>[];
  install(ctx: Context, assets: { [K in keyof A]: A[K] extends Asset<infer T> ? T : never }): void;
}

/** Declares a feature with its asset types checked against what install() reads. */
export const feature = <A extends Record<string, Asset<unknown>> = Record<string, never>>(f: Feature<A>): Feature<A> => f;
