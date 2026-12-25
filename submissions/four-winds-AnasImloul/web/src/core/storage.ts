// Keep the original storage keys so returning players retain their settings.
export const KEYS = {
  mute: 'starfall.mute',
  left: 'wildbond.left',
  prefs: 'wildbond.prefs',
  postfx: 'postfx',
} as const;

/** A localStorage key: one of KEYS, or one an owner keeps beside its code. */
export type StorageKey = string;

export const storage = {
  get(key: StorageKey, fallback: string | null = null): string | null {
    try { return localStorage.getItem(key) ?? fallback; } catch { return fallback; }
  },
  set(key: StorageKey, value: string | number | boolean): void {
    try { localStorage.setItem(key, String(value)); } catch { /* private mode or full */ }
  },
  json<T>(key: StorageKey, fallback: T): T {
    try { return (JSON.parse(localStorage.getItem(key) ?? 'null') as T | null) ?? fallback; } catch { return fallback; }
  },
  setJson(key: StorageKey, value: unknown): void { this.set(key, JSON.stringify(value)); },
};
