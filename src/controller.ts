import { refusedCookieExpiries } from './cookies';
import { consentModeParams, getStoredConsent, serializeConsent, type ConsentConfig, type ConsentState } from './state';

/** Where the visitor gave the answer: the first-visit banner, or "Cookie settings" later. */
export type ConsentSource = 'banner' | 'settings';

/** What a site hangs on an answer, beyond what every site does. */
export interface ConsentHooks {
  /** Other tools that follow the answer (product analytics opt-in/out). Runs
   *  right after the Consent Mode update, on every apply. */
  onApply?: (state: ConsentState) => void;
  /** Tell the server a visitor answered, so it can keep the record and set
   *  the cookie from its response. Never awaited; a failure is swallowed. */
  record?: (state: ConsentState, source: ConsentSource) => void | Promise<unknown>;
}

export interface ConsentController {
  readonly config: ConsentConfig;
  /** The visitor's stored answer in this browser, or null. */
  stored(): ConsentState | null;
  /** Apply a decision everywhere: Consent Mode update → onApply → refused cookies removed → cookie → subscribers. */
  apply(state: ConsentState): void;
  /** The visitor answered: apply it now, then tell the server (hooks.record). */
  answer(state: ConsentState, source: ConsentSource): void;
  /** Push an all-denied default (and the stored answer) if the data layer holds none yet. */
  ensureDefault(): void;
  /** Hear every applied decision. Returns the unsubscribe. */
  subscribe(listener: (state: ConsentState) => void): () => void;
  /** "Cookie settings" was pressed: ask the banner to open its choices. */
  openSettings(): void;
  subscribeSettings(listener: () => void): () => void;
}

type DataLayerWindow = { dataLayer?: unknown[]; location?: { hostname?: string } };

// A tag manager recognises a consent command only as an `arguments` object
// (what `gtag()` pushes), never a plain array.
// eslint-disable-next-line prefer-rest-params
const asArguments = function () { return arguments; } as unknown as (...cmd: unknown[]) => IArguments;

/** `gtag(...)`-shaped push onto window.dataLayer. */
export function pushGtagCommand(...args: unknown[]): void {
  if (typeof window === 'undefined') return;
  const w = window as unknown as DataLayerWindow;
  w.dataLayer = w.dataLayer || [];
  w.dataLayer.push(asArguments(...args));
}

/**
 * The one hook every consent decision on a site goes through, so the
 * signals have one author: the Consent Mode update, the site's own hooks,
 * removing the cookies of a refused purpose, and the first-party cookie the
 * inline script reads on the next page load — in this order.
 */
export function createConsent(config: ConsentConfig, hooks: ConsentHooks = {}): ConsentController {
  const listeners = new Set<(state: ConsentState) => void>();
  const settingsListeners = new Set<() => void>();

  function apply(state: ConsentState): void {
    if (typeof window === 'undefined') return;
    pushGtagCommand('consent', 'update', consentModeParams(state));
    hooks.onApply?.(state);
    // The tags stop on the update above; what they already stored goes too.
    const hostname = (window as unknown as DataLayerWindow).location?.hostname ?? '';
    for (const expiry of refusedCookieExpiries(document.cookie, state, hostname, config.optionalCookies)) document.cookie = expiry;
    document.cookie = `${config.cookieName}=${serializeConsent(state, config)}; path=/; max-age=${config.maxAgeSeconds}; samesite=lax`;
    listeners.forEach((l) => l(state));
  }

  return {
    config,
    stored: () => getStoredConsent(config),
    apply,
    answer(state, source) {
      apply(state);
      // Nothing waits on the server: if it fails, the answer still stands in
      // this browser for as long as the browser keeps the script's cookie.
      try {
        void Promise.resolve(hooks.record?.(state, source)).catch(() => {});
      } catch {
        // a hook that throws synchronously is no different
      }
    },
    /**
     * Safety net for pages where the inline default script never ran (a
     * framework may omit it from a client-rendered error shell): if the data
     * layer holds no consent default yet, push an all-denied one — the
     * strictest, whatever the model — and the stored answer now. Call it at
     * module evaluation of a client component, before the tag manager's
     * loader runs. Without a default, Google treats consent as granted.
     */
    ensureDefault() {
      if (typeof window === 'undefined') return;
      const dl = ((window as unknown as DataLayerWindow).dataLayer ?? []) as ArrayLike<unknown>[];
      const has = Array.from(dl).some((c) => c != null && typeof c === 'object' && c[0] === 'consent' && c[1] === 'default');
      if (has) return;
      pushGtagCommand('consent', 'default', {
        ad_personalization: 'denied',
        ad_storage: 'denied',
        ad_user_data: 'denied',
        analytics_storage: 'denied',
        functionality_storage: 'denied',
        personalization_storage: 'denied',
        security_storage: 'granted',
        wait_for_update: 500,
      });
      const stored = getStoredConsent(config);
      if (stored) pushGtagCommand('consent', 'update', consentModeParams(stored));
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    openSettings() {
      settingsListeners.forEach((l) => l());
    },
    subscribeSettings(listener) {
      settingsListeners.add(listener);
      return () => settingsListeners.delete(listener);
    },
  };
}
