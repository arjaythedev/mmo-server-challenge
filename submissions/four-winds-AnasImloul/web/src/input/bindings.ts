// Which key does what. Shortcuts follow the letter printed on the key, so they work on any layout; walking follows where
// the keys sit (a physical code), so W A S D stays a cluster. The player's own keys are kept with the settings
// (prefs `binds`); the defaults, the names keys show under and the checks for a key used twice are here.

export type WalkAction = 'up' | 'left' | 'down' | 'right';

export type BindAction = WalkAction | 'throw' | 'jutsu' | 'second' | 'smoke' | 'tool0' | 'tool1' | 'tool2' | 'tool3' | 'eat0' | 'eat1' | 'eat2' | 'eat3'
  | 'use' | 'fortune' | 'emotes' | 'rally' | 'pouch' | 'wardrobe' | 'quests' | 'war' | 'map' | 'chat' | 'zoomIn' | 'zoomOut';

export type BindEntry =
  | readonly [action: WalkAction, label: string, keys: readonly string[], kind: 'code']
  | readonly [action: Exclude<BindAction, WalkAction>, label: string, keys: readonly string[], kind?: undefined];

interface LayoutMap { get(code: string): string | undefined }
interface KeyboardApi { getLayoutMap?(): Promise<LayoutMap> }

/** [action, label, default keys, 'code' for walking]. Escape always opens the menu and closes panels. */
export const BINDABLE: readonly BindEntry[] = [
  ['up', 'Walk up', ['KeyW', 'ArrowUp'], 'code'],
  ['left', 'Walk left', ['KeyA', 'ArrowLeft'], 'code'],
  ['down', 'Walk down', ['KeyS', 'ArrowDown'], 'code'],
  ['right', 'Walk right', ['KeyD', 'ArrowRight'], 'code'],
  ['throw', 'Throw shuriken (or click)', ['space']],
  ['jutsu', 'Clan jutsu (or right-click)', ['q']],
  ['second', 'Second jutsu', ['r']],
  ['smoke', 'Smoke bomb', ['e']],
  ['tool0', 'Bomb', ['1']],
  ['tool1', 'Caltrops', ['2']],
  ['tool2', 'Kunai', ['3']],
  ['tool3', 'Dynamite', ['4']],
  ['eat0', 'Eat onigiri', ['5']],
  ['eat1', 'Eat noodles', ['6']],
  ['eat2', 'Eat a fortune cookie', ['7']],
  ['eat3', 'Eat honey', ['8']],
  ['use', 'Talk, shop, climb', ['f']],
  ['fortune', 'Pull a fortune', ['t']],
  ['emotes', 'Emote wheel', ['g']],
  ['rally', 'Rally your clan here', ['x']],
  ['pouch', 'Pouch and scrolls', ['i', 'b']],
  ['wardrobe', 'Wardrobe', ['c']],
  ['quests', 'Elder quests', ['j']],
  ['war', 'Clan war board', ['k', 'tab']],
  ['map', 'Map', ['m']],
  ['chat', 'Chat', ['enter']],
  ['zoomIn', 'Zoom in', ['+', '=']],
  ['zoomOut', 'Zoom out', ['-']],
];

/** The saved keys, as the settings keep them, and a way to hear when a setting changes. */
interface BindStore { get(k: 'binds'): Partial<Record<string, string[]>>; set(k: 'binds', v: Partial<Record<string, string[]>>): void; on(f: (k: string) => void): void }

export class Bindings {
  private layout: LayoutMap | null = null;

  constructor(private readonly store: BindStore) {}

  /** The keys bound to an action, the player's own or the defaults. */
  keys(action: BindAction): readonly string[] { return this.store.get('binds')[action] ?? BINDABLE.find((b) => b[0] === action)?.[2] ?? []; }

  bind(action: BindAction, slot: number, key: string): void {
    const keys = [...this.keys(action)];
    keys[slot] = key;
    this.store.set('binds', { ...this.store.get('binds'), [action]: keys.filter(Boolean) });
  }

  reset(): void { this.store.set('binds', {}); }

  /** Runs f whenever the player's keys change. */
  onChange(f: () => void): void { this.store.on((k) => { if (k === 'binds') f(); }); }

  /** What a key is called on this keyboard: the printed letter for a code, a short name for the rest. */
  label(k: string | undefined): string {
    if (!k) return '';
    if (/^Key[A-Z]$/.test(k)) return (this.layout?.get(k) ?? k.slice(3)).toUpperCase();
    if (/^Digit\d$/.test(k)) return k.slice(5);
    const named: Record<string, string> = { ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→', space: 'Space', shift: 'Shift', enter: 'Enter', tab: 'Tab', backspace: 'Bksp', control: 'Ctrl', alt: 'Alt' };
    return named[k] ?? (k.length === 1 ? k.toUpperCase() : k[0].toUpperCase() + k.slice(1));
  }

  /** The first key's name for an action, for keycaps across the interface. */
  cap(action: BindAction): string { return this.label(this.keys(action)[0]); }

  /** Other actions already using a key: [action label]. */
  clash(action: BindAction, key: string): string[] {
    const same = (a: string, b: string) => a && b && this.label(a).toLowerCase() === this.label(b).toLowerCase();
    return BINDABLE.filter(([a]) => a !== action && this.keys(a).some((k) => same(k, key))).map((b) => b[1]);
  }

  /** Asks the browser for the keyboard's layout, so letter keys show what is printed on them. */
  async readLayout(): Promise<void> {
    try { this.layout = await (navigator as Navigator & { keyboard?: KeyboardApi }).keyboard?.getLayoutMap?.() ?? null; } catch { this.layout = null; }
  }
}


declare module '../core/events.js' {
  interface GameEvents {
    /** The keyboard's layout is known: key names can show the letters printed on its keys. */
    'prefs:layout': void;
  }
}
