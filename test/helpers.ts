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
  uninstall(): void;
}

type G = { window?: unknown; document?: unknown; localStorage?: unknown; navigator?: unknown };

export function installBrowser(opts: { cookies?: string; hostname?: string; gpc?: boolean; storage?: boolean } = {}): FakeBrowser {
  const g = globalThis as unknown as G;
  const jar = new Map<string, string>();
  for (const part of (opts.cookies ?? '').split('; ').filter(Boolean)) jar.set(part.slice(0, part.indexOf('=')), part.slice(part.indexOf('=') + 1));
  const writes: string[] = [];
  const store = new Map<string, string>();
  const dataLayer: unknown[] = [];
  const storageListeners: ((event: { key: string; newValue: string | null }) => void)[] = [];
  let failStore = false;

  const document = {
    get cookie() {
      return [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
    },
    set cookie(line: string) {
      writes.push(line);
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
  };
  g.document = document;
  if (opts.storage !== false) g.localStorage = localStorage;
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
    uninstall() {
      g.window = previous.window;
      g.document = previous.document;
      g.localStorage = previous.localStorage;
      if (previous.navigator) Object.defineProperty(globalThis, 'navigator', previous.navigator);
      else delete (globalThis as { navigator?: unknown }).navigator;
    },
  };
}

/** Let every pending promise callback run. */
export const settle = async () => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};
