import { refusedCookieExpiries } from './cookies';
import {
  assertConsentConfig,
  browserGpc,
  consentAnsweredAt,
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
   * from `start(model)` with what applies at page start. It is always given
   * what APPLIES — the answer with Global Privacy Control on top in an
   * opt-out model — exactly what the tags were given. If it throws, the
   * error goes to `onError` and the rest of the decision still happens.
   */
  onApply?: (state: ConsentState, cause: ConsentCause) => void;
  /**
   * Tell the server a visitor answered, so it can keep the record. It gets
   * the answer as given (not what Global Privacy Control makes of it), where
   * it was given, and the moment (ms) — store the moment: requests can reach
   * the server out of order, and it is what puts them back in order. The
   * route must NOT set the consent cookie from this request (see
   * renewedConsentCookie). Never awaited. Return the `fetch` promise: a
   * rejection, or a response that is not `ok`, goes to `onError`.
   */
  record?: (state: ConsentState, source: ConsentSource, answeredAt: number) => void | Promise<unknown>;
  /**
   * Something around a decision failed: a hook threw, the record was not
   * taken, or the browser did not keep the answer ('storage': the answer is
   * in force on this page, but the consent cookie was refused, or reading it
   * back does not give the answer just written — the next page will not
   * have it). Report it to your monitoring. Every other step of the
   * decision still ran.
   *
   * A browser that offers no localStorage (site data blocked, some in-app
   * browsers) is NOT an error: the memory is only an extra copy that lets
   * other tabs follow, and the cookie alone carries the answer. Nothing is
   * reported for it, on page load or on an answer.
   */
  onError?: (error: unknown, step: ConsentErrorStep) => void;
}

export interface ConsentController {
  readonly config: ConsentConfig;
  /** The visitor's stored answer in this browser, or null. */
  stored(): ConsentState | null;
  /** What applies to this visitor now: the stored answer, else the model's rule, with Global Privacy Control (state.ts: effectiveConsent). */
  effective(model: ConsentModel): ConsentState;
  /**
   * Tell the controller which model this page runs under. `start(model)` and
   * `useConsentBanner` do it; until someone has, the controller assumes
   * 'opt-in', where Global Privacy Control changes nothing.
   */
  setModel(model: ConsentModel): void;
  /**
   * Apply an answer everywhere: Consent Mode update → onApply → refused
   * cookies removed → cookie and memory written → subscribers. The answer is
   * stored as given; tags, hooks and subscribers get what applies (the
   * answer with Global Privacy Control on top in an opt-out model).
   */
  apply(state: ConsentState): void;
  /** The visitor answered: apply it now, then tell the server (hooks.record). */
  answer(state: ConsentState, source: ConsentSource): void;
  /**
   * Call once when the page starts, before optional SDKs initialise (module
   * evaluation of the banner component is the place): makes sure a Consent
   * Mode default exists, puts right an out-of-date cookie (reconcile), and
   * runs `onApply` with what applies to this visitor, so every
   * tool starts from the same decision the tags did. Returns that decision.
   */
  start(model: ConsentModel): ConsentState;
  /** Push an all-denied default (and the stored answer) if the data layer holds none yet. `start` does this too. */
  ensureDefault(): void;
  /**
   * Put the cookie back in line with a later answer this browser remembers
   * (a page response that was already on its way when the visitor answered
   * in another tab). True when it had to. Runs by itself at start.
   */
  reconcile(): boolean;
  /** Stop listening for answers from other tabs and drop every subscriber. For a controller that is thrown away (tests, hot reload); a site's one controller never needs it. */
  dispose(): void;
  /** Hear every decision as it applies, from this tab or another. Returns the unsubscribe. */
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

  let model: ConsentModel = 'opt-in';
  const applies = (answer: ConsentState | null) => effectiveConsent(answer, model, browserGpc(), config);

  /** The cookie for a value, lasting what is left of that answer's life. */
  const cookieLine = (value: string) => {
    const answeredAt = consentAnsweredAt(value);
    // Rounded up: an answer written a millisecond after it was given still gets its whole life in seconds.
    const maxAge = answeredAt === null ? config.maxAgeSeconds : Math.max(1, Math.ceil((answeredAt + config.maxAgeSeconds * 1000 - Date.now()) / 1000));
    return `${config.cookieName}=${value}; path=/; max-age=${maxAge}; samesite=lax`;
  };
  const rawCookie = () => document.cookie.match(new RegExp(`(?:^|; )${config.cookieName}=([^;]*)`))?.[1];

  /**
   * The browser's own memory, or null where the browser offers none. Blocked
   * site data makes even touching `localStorage` throw (SecurityError); some
   * in-app browsers have none. Both are a kind of browser, not a failure:
   * the cookie carries the answer, so they are never reported.
   */
  const memory = {
    get(): string | null {
      try {
        return localStorage.getItem(config.cookieName);
      } catch {
        return null;
      }
    },
    set(value: string): void {
      try {
        localStorage.setItem(config.cookieName, value);
      } catch {
        // Full or refused. An older answer left there could be taken for the latest: take it away.
        memory.remove();
      }
    },
    remove(): void {
      try {
        localStorage.removeItem(config.cookieName);
      } catch {
        // no memory at all: nothing is remembered, so nothing can be stale
      }
    },
  };

  /** The consent cookie as this page reads it back, or undefined (also where reading cookies throws). */
  const readBack = () => {
    try {
      return rawCookie();
    } catch {
      return undefined;
    }
  };

  function reconcile(): boolean {
    if (typeof document === 'undefined') return false;
    const latest = memory.get();
    if (!latest) return false;
    const cookie = readBack();
    if (cookie === undefined || !readConsent(latest, config)) {
      // The cookie ended (expired, cleared), or the memory is past its own life: so is the answer.
      memory.remove();
      return false;
    }
    if (latest === cookie || (consentAnsweredAt(latest) ?? 0) < (consentAnsweredAt(cookie) ?? 0)) return false;
    try {
      document.cookie = cookieLine(latest);
      return true;
    } catch (error) {
      report(error, 'storage');
      return false;
    }
  }

  /**
   * One decision, start to finish. `answer` is what the visitor said; what
   * the tags, the hooks and the subscribers get is what applies. Nothing a
   * browser or a site can throw here stops the steps after it.
   */
  function decide(answer: ConsentState, cause: ConsentCause, persist: boolean): number {
    const answeredAt = Date.now();
    if (typeof window === 'undefined') return answeredAt;
    const state = applies(answer);
    pushGtagCommand('consent', 'update', consentModeParams(state));
    guarded('onApply', () => hooks.onApply?.(state, cause));
    if (persist) {
      guarded('storage', () => {
        const hostname = (window as unknown as DataLayerWindow).location?.hostname ?? '';
        for (const expiry of refusedCookieExpiries(document.cookie, state, hostname, config.optionalCookies)) document.cookie = expiry;
      });
      const value = serializeConsent(answer, config, answeredAt);
      let written = false;
      guarded('storage', () => {
        document.cookie = cookieLine(value);
        written = true;
      });
      // A browser that blocks cookies drops the write without a word; so
      // does a second cookie of the same name (another path or domain) that
      // this page reads first. Either way the next page will not have this
      // answer: that is the one storage failure worth hearing about.
      if (written && readBack() !== value) report(new Error(`the browser did not keep the consent cookie (${config.cookieName})`), 'storage');
      memory.set(value);
    }
    listeners.forEach((listener) => guarded('subscriber', () => listener(state)));
    return answeredAt;
  }

  // An answer in another tab of this site: this tab's tags and tools follow
  // it at once. The cookie and the memory were written there. It travels by
  // the memory's `storage` event, so a browser that refuses localStorage
  // keeps its tabs apart until each next loads a page.
  const onStorage = (event: StorageEvent) => {
    if (event.key !== config.cookieName || !event.newValue) return;
    const answer = readConsent(event.newValue, config);
    if (answer) decide(answer, 'other-tab', false);
  };
  const listens = typeof window !== 'undefined' && typeof window.addEventListener === 'function';
  if (listens) window.addEventListener('storage', onStorage);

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
    // What applies, not the bare answer: the inline script would have put
    // Global Privacy Control on top in an opt-out model, so this does too.
    const stored = getStoredConsent(config);
    if (stored || (model === 'opt-out' && browserGpc())) pushGtagCommand('consent', 'update', consentModeParams(applies(stored)));
  }

  return {
    config,
    stored: () => getStoredConsent(config),
    effective(forModel) {
      return effectiveConsent(getStoredConsent(config), forModel, browserGpc(), config);
    },
    setModel(next) {
      model = next;
    },
    apply(answer) {
      decide(answer, 'answer', true);
    },
    answer(answer, source) {
      const answeredAt = decide(answer, 'answer', true);
      // Nothing waits on the server, and nothing the server answers changes
      // the stored answer: it only keeps the record.
      let sent: void | Promise<unknown> = undefined;
      try {
        sent = hooks.record?.(answer, source, answeredAt);
      } catch (error) {
        report(error, 'record');
      }
      void Promise.resolve(sent)
        .then((response) => {
          const r = response as { ok?: unknown; status?: unknown } | null | undefined;
          if (r && typeof r === 'object' && r.ok === false) throw new Error(`consent record was refused${typeof r.status === 'number' ? ` (${r.status})` : ''}`);
        })
        .catch((error) => report(error, 'record'));
    },
    start(forModel) {
      model = forModel;
      ensureDefault();
      const state = applies(getStoredConsent(config));
      if (typeof window !== 'undefined') guarded('onApply', () => hooks.onApply?.(state, 'start'));
      return state;
    },
    ensureDefault,
    reconcile,
    dispose() {
      if (listens) window.removeEventListener('storage', onStorage);
      listeners.clear();
      settingsListeners.clear();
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
