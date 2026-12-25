// Loading files the game needs before it starts. A manifest maps a key to an asset, and an asset knows what it loads
// as: png() an image, json<T>() the parsed file typed as T, txt() and html() the text.

const fail = (src: string) => new Error(`${src} is missing`);

const missing = new WeakSet<object>();
const BLANK = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
let warned = false;

export const isMissing = (i: object): boolean => missing.has(i);

const standIn = (src: string): Promise<HTMLImageElement> => new Promise((ok) => {
  if (!warned) { warned = true; console.warn(`${src} is missing, and maybe more art: drawing plain shapes instead`); }
  const i = new Image();
  missing.add(i);
  i.onload = () => ok(i);
  i.src = BLANK;
});

/** Hides any <img> on the page whose file is not there, rather than the browser's broken-image mark; it keeps its room. */
export function hideMissingImages(): void {
  document.addEventListener('error', (e) => { if (e.target instanceof HTMLImageElement) e.target.style.visibility = 'hidden'; }, true);
}

export const loadImage = (src: string): Promise<HTMLImageElement> => new Promise((ok) => {
  const i = new Image();
  i.onload = () => ok(i);
  i.onerror = () => ok(standIn(src));
  i.src = src;
});

const fetched = <T>(src: string, read: (r: Response) => Promise<T>): Promise<T> => fetch(src).then((r) => { if (!r.ok) throw fail(src); return read(r); });
export const loadJson = <T>(src: string): Promise<T> => fetched(src, (r) => r.json() as Promise<T>);
export const loadText = (src: string): Promise<string> => fetched(src, (r) => r.text());

export interface Asset<T> { readonly path: string; readonly load: () => Promise<T> }

export const png = (path: string): Asset<HTMLImageElement> => ({ path, load: () => loadImage(path) });
export const json = <T>(path: string): Asset<T> => ({ path, load: () => loadJson<T>(path) });
export const txt = (path: string): Asset<string> => ({ path, load: () => loadText(path) });
export const html = (path: string): Asset<string> => ({ path, load: () => loadText(path) });

/**
 * A stylesheet: loading it adds a <link> at the end of <head>, so sheets are in the cascade in the order their loads
 * start. Like a <link> written in the page, a missing sheet leaves the page unstyled rather than stopping the game.
 */
export const css = (path: string): Asset<void> => ({
  path,
  load: () => new Promise<void>((done) => {
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = path;
    link.onload = () => done();
    link.onerror = () => done();
    document.head.append(link);
  }),
});

/** The compiled modules' root (web/js/) and the sources' (web/src/), where each module's own files sit. */
const JS = new URL('../', import.meta.url).href, SRC = new URL('../src/', JS).href;

/**
 * Asset kinds whose paths are relative to the source folder of the module at `moduleUrl` (its import.meta.url): a
 * module compiled to web/js/features/hud/index.js finds html('vitals/vitals.html') at web/src/features/hud/vitals/.
 */
export function relativeTo(moduleUrl: string) {
  if (!moduleUrl.startsWith(JS)) throw new Error(`${moduleUrl} is not a module under ${JS}`);
  const dir = new URL(moduleUrl.slice(JS.length).replace(/[^/]*$/, ''), SRC), at = (path: string) => new URL(path, dir).href;
  return {
    /** The URL of a file there, for what isn't loaded as an asset (an <img> in markup). */
    url: at,
    png: (path: string) => png(at(path)),
    json: <T>(path: string) => json<T>(at(path)),
    txt: (path: string) => txt(at(path)),
    html: (path: string) => html(at(path)),
    css: (path: string) => css(at(path)),
  };
}

export type Manifest = Record<string, Asset<unknown>>;
export type Loaded<M extends Manifest> = { [K in keyof M]: M[K] extends Asset<infer T> ? T : never };

/** Every asset in the manifest at once. */
export async function load<M extends Manifest>(manifest: M): Promise<Loaded<M>> {
  const keys = Object.keys(manifest);
  const loaded = await Promise.all(keys.map((k) => manifest[k]!.load()));
  return Object.fromEntries(keys.map((k, i) => [k, loaded[i]])) as Loaded<M>;
}
