// The visitor's answer to the cookie banner, how it is stored, and its
// Google Consent Mode v2 shape. Pure: no framework, and no browser API
// beyond guarded reads of document.cookie and navigator, so a server can
// read the same cookie off a request.

/** What a visitor can say yes or no to. Necessary cookies are not a purpose: they are not optional. */
export type Purpose = 'analytics' | 'marketing';

export interface ConsentState {
  /** analytics_storage — measuring how the site is used. */
  analytics: boolean;
  /** ad_storage + ad_user_data + ad_personalization — ad platforms, ad conversions. */
  marketing: boolean;
}

/**
 * How a site (or one market of it) treats a visitor who has not answered:
 * - 'opt-in': nothing optional runs until the visitor says yes; the banner
 *   asks on the first visit (UK, EU).
 * - 'opt-out': everything runs until the visitor says no; no banner on
 *   arrival, a "Cookie settings" link is where they say no, and a browser
 *   that sends Global Privacy Control has already said no to marketing.
 */
export type ConsentModel = 'opt-in' | 'opt-out';

/** One optional cookie a tag sets: how to recognise its name, and who sets it. */
export interface OptionalCookie {
  pattern: RegExp;
  setBy: string;
}

/** What a site decides about its own consent; everything else here is the same for every site. */
export interface ConsentConfig {
  /** The first-party cookie the answer is stored in, e.g. "pz_consent". */
  cookieName: string;
  /**
   * The version of what the visitor is asked to agree to. Raise it when a
   * purpose is added or changed, or a new kind of recipient joins one (a new
   * ad platform under marketing): every stored answer below it stops
   * counting and the visitor is asked again. Rewording the banner does not
   * need a new version. An answer stored without a version is version 1.
   */
  version: number;
  /** How long an answer stands before the visitor is asked again, in seconds. */
  maxAgeSeconds: number;
  /**
   * Every optional cookie the site's tags set, by purpose. One list with two
   * jobs: what is removed from the browser when a purpose is refused or
   * withdrawn, and what the site's privacy policy has to name.
   */
  optionalCookies: Record<Purpose, readonly OptionalCookie[]>;
}

export type Signal = 'granted' | 'denied';
export interface ConsentModeParams {
  analytics_storage: Signal;
  ad_storage: Signal;
  ad_user_data: Signal;
  ad_personalization: Signal;
  functionality_storage: Signal;
  personalization_storage: Signal;
}

/** Compact cookie value: "a1m0v1" = analytics granted, marketing denied,
 *  answered under version 1. Short so the inline restore script's parser
 *  stays a one-liner. */
export function serializeConsent(state: ConsentState, config: Pick<ConsentConfig, 'version'>): string {
  return `a${state.analytics ? 1 : 0}m${state.marketing ? 1 : 0}v${config.version}`;
}

/** The answer in a cookie value, or null when there is none that still
 *  counts (no cookie, junk, or an answer to an older version). */
export function readConsent(value: string | undefined | null, config: Pick<ConsentConfig, 'version'>): ConsentState | null {
  const m = value?.match(/^a([01])m([01])(?:v(\d+))?$/);
  if (!m) return null;
  if (Number(m[3] ?? 1) < config.version) return null;
  return { analytics: m[1] === '1', marketing: m[2] === '1' };
}

/** What applies to a visitor who has not answered. `gpc` is the browser's
 *  Global Privacy Control signal (navigator.globalPrivacyControl, or the
 *  `Sec-GPC: 1` request header). */
export function unansweredConsent(model: ConsentModel, gpc: boolean): ConsentState {
  if (model === 'opt-in') return { analytics: false, marketing: false };
  return { analytics: true, marketing: !gpc };
}

/** The Consent Mode signal every optional storage type starts in. */
export function defaultSignal(model: ConsentModel): Signal {
  return model === 'opt-in' ? 'denied' : 'granted';
}

/** A decision as Consent Mode signals. Functionality is always granted (the
 *  banner has no switch for it: nothing optional is stored under it);
 *  personalization follows analytics. */
export function consentModeParams(state: ConsentState): ConsentModeParams {
  const a: Signal = state.analytics ? 'granted' : 'denied';
  const m: Signal = state.marketing ? 'granted' : 'denied';
  return {
    analytics_storage: a,
    ad_storage: m,
    ad_user_data: m,
    ad_personalization: m,
    functionality_storage: 'granted',
    personalization_storage: a,
  };
}

/** Global Privacy Control as this browser reports it. */
export function browserGpc(): boolean {
  return typeof navigator !== 'undefined' && (navigator as Navigator & { globalPrivacyControl?: boolean }).globalPrivacyControl === true;
}

/** The visitor's stored decision in this browser, or null when undecided. */
export function getStoredConsent(config: Pick<ConsentConfig, 'cookieName' | 'version'>): ConsentState | null {
  if (typeof document === 'undefined') return null;
  const m = document.cookie.match(new RegExp(`(?:^|; )${config.cookieName}=([^;]+)`));
  return readConsent(m?.[1], config);
}

/**
 * The consent cookie as a server sets it on a response. Set it from the
 * server as well as from the browser: Safari cuts a cookie written by a
 * script to seven days, one set by a response keeps its full life. Readable
 * by scripts on purpose — the inline script restores the answer from it
 * before any tag loads.
 */
export function consentCookie(state: ConsentState, config: ConsentConfig, opts: { secure: boolean }) {
  return {
    name: config.cookieName,
    value: serializeConsent(state, config),
    options: { path: '/', maxAge: config.maxAgeSeconds, sameSite: 'lax' as const, secure: opts.secure },
  };
}
