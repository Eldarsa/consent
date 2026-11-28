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

/**
 * One optional cookie a tag sets, and who sets it. Give either:
 * - `pattern`: matches the names of cookies the page can SEE. A page only
 *   sees cookies whose path covers its own address, so a pattern finds a
 *   cookie set on `/app` only from pages under `/app`.
 * - `name`: the exact name. It is removed on every listed path without
 *   having to be seen first — use this for a cookie set on a path other
 *   than `/`.
 */
export type OptionalCookie = {
  setBy: string;
  /** The paths the cookie may have been set on. A cookie can only be removed
   *  by naming its path. Default: `['/']`, where tags set theirs. */
  paths?: readonly string[];
} & (
  | { /** No `g` or `y` flag: those make a pattern remember where it last matched. */ pattern: RegExp; name?: undefined }
  | { name: string; pattern?: undefined }
);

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
  /**
   * In an opt-out model, what decides when the browser sends Global Privacy
   * Control and the visitor has also stored a yes to marketing:
   * - 'signal-wins' (default): the signal. Marketing stays off for as long
   *   as the browser sends it, whatever was answered before.
   * - 'answer-wins': the stored answer.
   * Has no effect in an opt-in model, where nothing runs without a yes.
   */
  globalPrivacyControl?: 'signal-wins' | 'answer-wins';
}

/**
 * Refuses a config that would misbehave somewhere else later: a cookie name
 * that is not a plain name (it is written into cookies, a regular expression
 * and an inline script), a version or lifetime that is not a positive whole
 * number, a cookie pattern that remembers state, a path that is not a path.
 * Checks the fields it is given; every entry point of the package calls it.
 */
export function assertConsentConfig(config: Partial<ConsentConfig>): void {
  const fail = (what: string): never => {
    throw new Error(`consent config: ${what}`);
  };
  if ('cookieName' in config && !/^[A-Za-z0-9_-]+$/.test(String(config.cookieName))) fail(`cookie name ${JSON.stringify(config.cookieName)} is not a plain name`);
  if ('version' in config && !(Number.isInteger(config.version) && config.version! >= 1)) fail(`version ${config.version} is not a whole number from 1 up`);
  if ('maxAgeSeconds' in config && !(Number.isInteger(config.maxAgeSeconds) && config.maxAgeSeconds! > 0)) fail(`maxAgeSeconds ${config.maxAgeSeconds} is not a positive whole number`);
  if (config.globalPrivacyControl !== undefined && config.globalPrivacyControl !== 'signal-wins' && config.globalPrivacyControl !== 'answer-wins') fail(`globalPrivacyControl ${JSON.stringify(config.globalPrivacyControl)} is not a known policy`);
  for (const [purpose, cookies] of Object.entries(config.optionalCookies ?? {})) {
    for (const { pattern, name, paths } of cookies) {
      if ((pattern === undefined) === (name === undefined)) fail(`${purpose}: a cookie needs a pattern or a name, one of the two`);
      if (name !== undefined && !/^[A-Za-z0-9_.$-]+$/.test(name)) fail(`${purpose}: cookie name ${JSON.stringify(name)} is not a plain name`);
      if (pattern !== undefined && !(pattern instanceof RegExp)) fail(`${purpose}: a cookie pattern is not a RegExp`);
      if (pattern && (pattern.global || pattern.sticky)) fail(`${purpose}: ${pattern} has a g or y flag, which makes it match differently from one call to the next`);
      for (const path of paths ?? []) if (!path.startsWith('/')) fail(`${purpose}: path ${JSON.stringify(path)} does not start with /`);
    }
  }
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

const VALUE = /^a([01])m([01])(?:v(\d+))?(?:t(\d+))?$/;

/**
 * The stored value for an answer: "a1m0v1t1764342000000" = analytics
 * granted, marketing denied, answered under version 1, at that moment
 * (milliseconds). The moment is what makes an answer end on time however
 * often its cookie is renewed, and what lets two copies of an answer be
 * compared: the later one is the answer. Short, so the inline restore
 * script's parser stays a one-liner.
 */
export function serializeConsent(state: ConsentState, config: Pick<ConsentConfig, 'version'>, answeredAt: number = Date.now()): string {
  return `a${state.analytics ? 1 : 0}m${state.marketing ? 1 : 0}v${config.version}t${Math.floor(answeredAt)}`;
}

/** When the answer in a stored value was given (ms), or null: no value, junk,
 *  or a value from before answers carried their moment. */
export function consentAnsweredAt(value: string | undefined | null): number | null {
  const t = value?.match(VALUE)?.[4];
  return t === undefined ? null : Number(t);
}

/**
 * The answer in a stored value, or null when there is none that still counts:
 * no value, junk, an answer to an older version, or — when the config says
 * how long an answer stands — an answer older than that.
 *
 * What an answer is valid for: this browser, on this host, under this cookie
 * name, for `maxAgeSeconds` from the moment it was given, until the version
 * is raised. It carries no market and no model. Sites that serve markets
 * with different rules from one host should give each its own cookie name,
 * or an answer given under one market's wording counts in the other. An
 * answer to a HIGHER version than the site now runs also counts: that is
 * what a rollback looks like, and it assumes a version only ever adds to
 * what was asked. If a version can also take something away, raise it again
 * instead of rolling back.
 *
 * A value with no moment in it (stored by 0.2 or earlier) is as old as its
 * cookie lets it be; the server gives it one at the next renewal.
 */
export function readConsent(
  value: string | undefined | null,
  config: Pick<ConsentConfig, 'version'> & Partial<Pick<ConsentConfig, 'maxAgeSeconds'>>,
  now: number = Date.now(),
): ConsentState | null {
  const m = value?.match(VALUE);
  if (!m) return null;
  if (Number(m[3] ?? 1) < config.version) return null;
  if (m[4] !== undefined && config.maxAgeSeconds !== undefined && now >= Number(m[4]) + config.maxAgeSeconds * 1000) return null;
  return { analytics: m[1] === '1', marketing: m[2] === '1' };
}

/** What applies to a visitor who has not answered. `gpc` is the browser's
 *  Global Privacy Control signal (navigator.globalPrivacyControl, or the
 *  `Sec-GPC: 1` request header). */
export function unansweredConsent(model: ConsentModel, gpc: boolean): ConsentState {
  if (model === 'opt-in') return { analytics: false, marketing: false };
  return { analytics: true, marketing: !gpc };
}

/**
 * What applies to a visitor right now: their stored answer, or the model's
 * rule when there is none — and, in an opt-out model, Global Privacy Control
 * on top of either unless the site chose 'answer-wins'. Use this wherever
 * something has to follow consent: an SDK starting up, a server reading the
 * cookie off a request (`gpc` = the `Sec-GPC: 1` header).
 */
export function effectiveConsent(
  stored: ConsentState | null,
  model: ConsentModel,
  gpc: boolean,
  config: Pick<ConsentConfig, 'globalPrivacyControl'> = {},
): ConsentState {
  const state = stored ?? unansweredConsent(model, gpc);
  if (model === 'opt-out' && gpc && config.globalPrivacyControl !== 'answer-wins') return { ...state, marketing: false };
  return state;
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

function cookieValue(cookieName: string): string | undefined {
  return document.cookie.match(new RegExp(`(?:^|; )${cookieName}=([^;]*)`))?.[1];
}

/**
 * The stored value in this browser, or undefined: the cookie, unless the
 * browser's own memory holds a LATER answer.
 *
 * The browser owns the answer. It writes the cookie the moment the visitor
 * answers, and the server only ever sends back the value the browser sent it
 * (renewedConsentCookie). One case is left where a response can still land
 * out of date: a page request already on its way from one tab while the
 * visitor answers in another. So every answer is also kept in localStorage
 * under the cookie's name, with its moment, and the later of the two is the
 * answer. The memory only corrects a cookie that exists: with no cookie
 * (expired, cleared) it counts for nothing, so an answer ends when its
 * cookie does.
 */
export function storedConsentValue(config: Pick<ConsentConfig, 'cookieName' | 'version'> & Partial<Pick<ConsentConfig, 'maxAgeSeconds'>>): string | undefined {
  if (typeof document === 'undefined') return undefined;
  assertConsentConfig({ cookieName: config.cookieName });
  const cookie = cookieValue(config.cookieName);
  if (cookie === undefined) return undefined;
  try {
    const latest = localStorage.getItem(config.cookieName);
    if (latest && latest !== cookie && readConsent(latest, config) && (consentAnsweredAt(latest) ?? 0) >= (consentAnsweredAt(cookie) ?? 0)) return latest;
  } catch {
    // no storage in this browser: the cookie is all there is
  }
  return cookie;
}

/** The visitor's stored decision in this browser, or null when undecided. */
export function getStoredConsent(config: Pick<ConsentConfig, 'cookieName' | 'version'> & Partial<Pick<ConsentConfig, 'maxAgeSeconds'>>): ConsentState | null {
  return readConsent(storedConsentValue(config), config);
}

/**
 * The consent cookie for a server to set on the response to a PAGE request,
 * given the value that request carried — or null when it carried no answer
 * that still counts.
 *
 * Why the server sets it at all: Safari cuts a cookie written by a script to
 * seven days; one set by a response keeps its life. Why from the page
 * request's own cookie and nothing else: the browser owns the answer. A
 * server that sets the cookie from an answer it was sent (a record request)
 * can have that response land after a later answer and put the older one
 * back, with no page open to notice. The value a page request carries is the
 * browser's own, and no script runs while the page loads.
 *
 * The cookie keeps the end it already had: its life is counted from the
 * moment of the answer, not from this renewal. A value with no moment in it
 * (from before 0.3) is given this one. Readable by scripts on purpose — the
 * inline script restores the answer from it before any tag loads.
 */
export function renewedConsentCookie(
  value: string | undefined | null,
  config: Pick<ConsentConfig, 'cookieName' | 'version' | 'maxAgeSeconds'>,
  opts: { secure: boolean; now?: number },
): { name: string; value: string; options: { path: '/'; maxAge: number; sameSite: 'lax'; secure: boolean } } | null {
  assertConsentConfig(config);
  const now = opts.now ?? Date.now();
  const state = readConsent(value, config, now);
  if (!state || !value) return null;
  const answeredAt = consentAnsweredAt(value) ?? now;
  const maxAge = Math.floor((answeredAt + config.maxAgeSeconds * 1000 - now) / 1000);
  if (maxAge <= 0) return null;
  return {
    name: config.cookieName,
    value: consentAnsweredAt(value) === null ? `${value}t${Math.floor(now)}` : value,
    options: { path: '/', maxAge, sameSite: 'lax', secure: opts.secure },
  };
}
