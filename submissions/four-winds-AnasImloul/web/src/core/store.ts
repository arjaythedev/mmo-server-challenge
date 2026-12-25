// The game's state, one slice per owner. A feature names its slice and its shape the way it names its events:
//
//   declare module '../../core/store.js' {
//     interface GameState { player: PlayerState }
//   }
//
// and gives its initial value in its manifest (`state: () => ({ player: newPlayer() })`). main.ts puts every slice in
// place before any feature installs, so a slice is there, at its initial value, even when its owner is left out
// (?without=). The owner takes the one mutable reference with own(); everyone else reads store.state, which the
// compiler keeps read-only.

export interface GameState {}

/** A value as everyone but its owner sees it: nothing in it can be assigned. */
export type Frozen<T> = T extends (...args: never[]) => unknown ? T
  : T extends Map<infer K, infer V> ? ReadonlyMap<K, Frozen<V>>
  : T extends Set<infer V> ? ReadonlySet<Frozen<V>>
  : T extends object ? { readonly [P in keyof T]: Frozen<T[P]> }
  : T;

export type StateView = { readonly [K in keyof GameState]: Frozen<GameState[K]> };

export class Store {
  private readonly slices: Partial<GameState> = {};
  private readonly owners = new Set<keyof GameState>();

  /** Every slice, read-only. */
  get state(): StateView { return this.slices as StateView; }

  /** Puts slices in place at their initial values. */
  init(initial: Partial<GameState>): void {
    for (const key of Object.keys(initial) as (keyof GameState)[]) {
      if (key in this.slices) throw new Error(`state slice ${String(key)} is declared twice`);
    }
    Object.assign(this.slices, initial);
  }

  /** The one writable reference to a slice, for its owner. */
  own<K extends keyof GameState>(key: K): GameState[K] {
    if (this.owners.has(key)) throw new Error(`state slice ${String(key)} has an owner already`);
    const slice = this.slices[key];
    if (slice === undefined) throw new Error(`state slice ${String(key)} was never declared`);
    this.owners.add(key);
    return slice;
  }
}
