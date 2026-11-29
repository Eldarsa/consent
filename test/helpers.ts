/**
 * A browser small enough to read in a test and honest enough to trust: a
 * cookie jar where an assignment sets or (max-age=0) removes ONE cookie and
 * a read gives "a=1; b=2", a localStorage, a data layer, and `storage`
 * listeners. Installed as the globals the package touches.
 */
export interface FakeBrowser {
  jar: Map<string, string>;
  /** Every `document.cookie = …` in order. */
  writes: string[];
  store: Map<string, string>;
  dataLayer: unknown[];
  /** The consent commands on the data layer, as plain arrays. */
  commands(): unknown[][];
  /** Another tab of the same site answered: its write to the shared storage, and the event this tab gets. */
  otherTab(key: string, value: string): void;
  /** Make the next localStorage.setItem throw (quota, blocked). */
  failNextStore(): void;
  /** Make every `document.cookie = …` throw from now on (a browser that refuses cookie access). */
  failCookieWrites(): void;
  /** Ignore every `document.cookie = …` from now on, without an error (a browser that blocks cookies). */
  dropCookieWrites(): void;
  /** How many `storage` listeners are registered. */
  storageListenerCount(): number;
  uninstall(): void;
}

type G = { window?: unknown; document?: unknown; localStorage?: unknown; navigator?: unknown };

/**
 * storage: true (default) = a working localStorage; false = none at all;
 * 'blocked' = site data blocked: touching `localStorage` throws SecurityError,
 * as Chrome does.
 */
export function installBrowser(opts: { cookies?: string; hostname?: string; gpc?: boolean; storage?: boolean | 'blocked' } = {}): FakeBrowser {
  const g = globalThis as unknown as G;
  const jar = new Map<string, string>();
  for (const part of (opts.cookies ?? '').split('; ').filter(Boolean)) jar.set(part.slice(0, part.indexOf('=')), part.slice(part.indexOf('=') + 1));
  const writes: string[] = [];
  const store = new Map<string, string>();
  const dataLayer: unknown[] = [];
  const storageListeners: ((event: { key: string; newValue: string | null }) => void)[] = [];
  let failStore = false;
  let failCookies = false;
  let dropCookies = false;

  const document = {
    get cookie() {
      return [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
    },
    set cookie(line: string) {
      if (failCookies) throw new Error('SecurityError: cookies are refused');
      writes.push(line);
      if (dropCookies) return;
      const [pair] = line.split(';');
      const name = pair.slice(0, pair.indexOf('='));
      if (/max-age=0/.test(line)) jar.delete(name);
      else jar.set(name, pair.slice(pair.indexOf('=') + 1));
    },
  };
  const localStorage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      if (failStore) {
        failStore = false;
        throw new Error('QuotaExceededError');
      }
      store.set(key, value);
    },
    removeItem: (key: string) => void store.delete(key),
  };
  const previous = { window: g.window, document: g.document, localStorage: g.localStorage, navigator: Object.getOwnPropertyDescriptor(globalThis, 'navigator') };
  g.window = {
    dataLayer,
    location: { hostname: opts.hostname ?? 'www.example.com' },
    addEventListener: (type: string, listener: (event: { key: string; newValue: string | null }) => void) => {
      if (type === 'storage') storageListeners.push(listener);
    },
    removeEventListener: (type: string, listener: (event: { key: string; newValue: string | null }) => void) => {
      const at = storageListeners.indexOf(listener);
      if (type === 'storage' && at >= 0) storageListeners.splice(at, 1);
    },
  };
  g.document = document;
  if (opts.storage === 'blocked') {
    Object.defineProperty(globalThis, 'localStorage', {
      get() {
        throw new Error("SecurityError: Failed to read the 'localStorage' property from 'Window': Access is denied for this document.");
      },
      configurable: true,
    });
  } else if (opts.storage !== false) g.localStorage = localStorage;
  else delete g.localStorage;
  Object.defineProperty(globalThis, 'navigator', { value: { globalPrivacyControl: opts.gpc === true }, configurable: true });

  return {
    jar,
    writes,
    store,
    dataLayer,
    commands: () => dataLayer.map((c) => Array.from(c as ArrayLike<unknown>)).filter((c) => c[0] === 'consent'),
    otherTab(key, value) {
      store.set(key, value);
      jar.set(key, value);
      storageListeners.forEach((l) => l({ key, newValue: value }));
    },
    failNextStore: () => {
      failStore = true;
    },
    failCookieWrites: () => {
      failCookies = true;
    },
    dropCookieWrites: () => {
      dropCookies = true;
    },
    storageListenerCount: () => storageListeners.length,
    uninstall() {
      g.window = previous.window;
      g.document = previous.document;
      Object.defineProperty(globalThis, 'localStorage', { value: previous.localStorage, writable: true, configurable: true });
      if (previous.navigator) Object.defineProperty(globalThis, 'navigator', previous.navigator);
      else delete (globalThis as { navigator?: unknown }).navigator;
    },
  };
}

/** Let every pending promise callback run. */
export const settle = async () => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};

/** A stored value without its moment: "a1m0v1t1764342000000" → "a1m0v1". */
export const flags = (value: string | undefined | null) => value?.replace(/t\d+$/, '');
/** The max-age a cookie write asked for, in seconds. */
export const maxAgeOf = (line: string) => Number(line.match(/max-age=(\d+)/)?.[1]);
