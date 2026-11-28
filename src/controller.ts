import { refusedCookieExpiries } from './cookies';
import {
  assertConsentConfig,
  browserGpc,
  consentModeParams,
  effectiveConsent,
  getStoredConsent,
  readConsent,
  serializeConsent,
  type ConsentConfig,
  type ConsentModel,
  type ConsentState,
} from './state';

/** Where the visitor gave the answer: the first-visit banner, or "Cookie settings" later. */
export type ConsentSource = 'banner' | 'settings';

/**
 * Why `onApply` is running:
 * - 'answer': the visitor just answered here.
 * - 'start': the page is starting up (`start(model)`): what applies to this
 *   visitor, whether or not they ever answered.
 * - 'other-tab': the visitor answered in another tab of this site.
 */
export type ConsentCause = 'answer' | 'start' | 'other-tab';

/** Which step failed, for `onError`. Nothing here ever stops an answer from being applied. */
export type ConsentErrorStep = 'onApply' | 'subscriber' | 'record' | 'storage';

/** What a site hangs on an answer, beyond what every site does. */
export interface ConsentHooks {
  /**
   * Other tools that follow consent (product analytics opt-in and opt-out).
   * Runs right after the Consent Mode update on every decision, and once
   * from `start(model)` with what applies at page start. If it throws, the
   * error goes to `onError` and the rest of the decision still happens.
   */
  onApply?: (state: ConsentState, cause: ConsentCause) => void;
  /**
   * Tell the server a visitor answered, so it can keep the record and set
   * the cookie from its response. Never awaited. Return the `fetch` promise:
   * a rejection, or a response that is not `ok`, goes to `onError`.
   */
  record?: (state: ConsentState, source: ConsentSource) => void | Promise<unknown>;
  /**
   * Something around a decision failed: a hook threw, the record was not
   * taken, storage was refused. Report it to your monitoring. The decision
   * itself was applied all the same.
   */
  onError?: (error: unknown, step: ConsentErrorStep) => void;
}

export interface ConsentController {
  readonly config: ConsentConfig;
  /** The visitor's stored answer in this browser, or null. */
  stored(): ConsentState | null;
  /** What applies to this visitor now: the stored answer, else the model's rule, with Global Privacy Control (state.ts: effectiveConsent). */
  effective(model: ConsentModel): ConsentState;
  /** Apply a decision everywhere: Consent Mode update → onApply → refused cookies removed → cookie and memory written → subscribers. */
  apply(state: ConsentState): void;
  /** The visitor answered: apply it now, then tell the server (hooks.record). */
  answer(state: ConsentState, source: ConsentSource): void;
  /**
   * Call once when the page starts, before optional SDKs initialise (module
   * evaluation of the banner component is the place): makes sure a Consent
   * Mode default exists, puts right a cookie a late server response got
   * wrong, and runs `onApply` with what applies to this visitor, so every
   * tool starts from the same decision the tags did. Returns that decision.
   */
  start(model: ConsentModel): ConsentState;
  /** Push an all-denied default (and the stored answer) if the data layer holds none yet. `start` does this too. */
  ensureDefault(): void;
  /**
   * Put the cookie back in line with the latest answer this browser
   * remembers, if a late server response replaced it. True when it had to.
   * Runs by itself at start and after every record; call it yourself after
   * any other request whose response may set the consent cookie.
   */
  reconcile(): boolean;
  /** Hear every applied decision, from this tab or another. Returns the unsubscribe. */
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
 *
 * About that order: the update is a command on the data layer, and a tag
 * manager acts on it when it processes that command — normally at once, but
 * not provably before the next line here runs. A tag that was mid-flight may
 * still write a cookie after the cleanup. The cookie is the durable part:
 * from the next page load every tag starts denied. Check the behaviour you
 * rely on against your own container.
 */
export function createConsent(config: ConsentConfig, hooks: ConsentHooks = {}): ConsentController {
  assertConsentConfig(config);
  const listeners = new Set<(state: ConsentState) => void>();
  const settingsListeners = new Set<() => void>();

  const report = (error: unknown, step: ConsentErrorStep) => {
    try {
      hooks.onError?.(error, step);
    } catch {
      // a failing error hook has nowhere left to go
    }
  };
  /** Run a piece of site code; its failure is reported and never stops the decision. */
  const guarded = (step: ConsentErrorStep, run: () => void) => {
    try {
      run();
    } catch (error) {
      report(error, step);
    }
  };

  const cookieLine = (value: string) => `${config.cookieName}=${value}; path=/; max-age=${config.maxAgeSeconds}; samesite=lax`;
  const rawCookie = () => document.cookie.match(new RegExp(`(?:^|; )${config.cookieName}=([^;]*)`))?.[1];

  /** Keep the latest answer where no server response can overwrite it (state.ts: storedConsentValue). */
  function remember(value: string): void {
    try {
      localStorage.setItem(config.cookieName, value);
    } catch (error) {
      // An older answer left there would outrank the cookie written now: take it away.
      try {
        localStorage.removeItem(config.cookieName);
      } catch {
        // storage is off altogether: nothing is remembered, so nothing can be stale
      }
      report(error, 'storage');
    }
  }

  function reconcile(): boolean {
    if (typeof document === 'undefined') return false;
    try {
      const cookie = rawCookie();
      const latest = localStorage.getItem(config.cookieName);
      if (!latest) return false;
      if (cookie === undefined) {
        // The cookie ended (expired, cleared): so does the answer.
        localStorage.removeItem(config.cookieName);
        return false;
      }
      if (latest === cookie || !readConsent(latest, config)) return false;
      document.cookie = cookieLine(latest);
      return true;
    } catch {
      return false;
    }
  }

  function decide(state: ConsentState, cause: ConsentCause, persist: boolean): void {
    if (typeof window === 'undefined') return;
    pushGtagCommand('consent', 'update', consentModeParams(state));
    guarded('onApply', () => hooks.onApply?.(state, cause));
    if (persist) {
      const hostname = (window as unknown as DataLayerWindow).location?.hostname ?? '';
      for (const expiry of refusedCookieExpiries(document.cookie, state, hostname, config.optionalCookies)) document.cookie = expiry;
      const value = serializeConsent(state, config);
      document.cookie = cookieLine(value);
      remember(value);
    }
    listeners.forEach((listener) => guarded('subscriber', () => listener(state)));
  }

  // An answer in another tab of this site: this tab's tags and tools follow
  // it at once. The cookie and the memory were written there.
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('storage', (event) => {
      if (event.key !== config.cookieName || !event.newValue) return;
      const state = readConsent(event.newValue, config);
      if (state) decide(state, 'other-tab', false);
    });
  }

  function ensureDefault(): void {
    if (typeof window === 'undefined') return;
    reconcile();
    const dl = ((window as unknown as DataLayerWindow).dataLayer ?? []) as ArrayLike<unknown>[];
    const has = Array.from(dl).some((c) => c != null && typeof c === 'object' && c[0] === 'consent' && c[1] === 'default');
    if (has) return;
    // The inline default script never ran here (a framework may omit it from
    // a client-rendered error shell). Without a default, Google treats
    // consent as granted: push the strictest one, whatever the model, and
    // the stored answer.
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
  }

  const effective = (model: ConsentModel) => effectiveConsent(getStoredConsent(config), model, browserGpc(), config);

  return {
    config,
    stored: () => getStoredConsent(config),
    effective,
    apply: (state) => decide(state, 'answer', true),
    answer(state, source) {
      decide(state, 'answer', true);
      // Nothing waits on the server. Whatever it answers, and in whatever
      // order its answers arrive, the cookie ends up as the latest answer.
      let sent: void | Promise<unknown> = undefined;
      try {
        sent = hooks.record?.(state, source);
      } catch (error) {
        report(error, 'record');
      }
      void Promise.resolve(sent)
        .then((response) => {
          const r = response as { ok?: unknown; status?: unknown } | null | undefined;
          if (r && typeof r === 'object' && r.ok === false) throw new Error(`consent record was refused${typeof r.status === 'number' ? ` (${r.status})` : ''}`);
        })
        .catch((error) => report(error, 'record'))
        .then(() => {
          reconcile();
        });
    },
    start(model) {
      ensureDefault();
      const state = effective(model);
      if (typeof window !== 'undefined') guarded('onApply', () => hooks.onApply?.(state, 'start'));
      return state;
    },
    ensureDefault,
    reconcile,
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
