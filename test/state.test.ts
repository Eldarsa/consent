import { afterEach, describe, expect, it } from 'vitest';
import {
  assertConsentConfig,
  consentCookie,
  effectiveConsent,
  consentModeParams,
  defaultSignal,
  getStoredConsent,
  readConsent,
  serializeConsent,
  unansweredConsent,
  type ConsentConfig,
} from '../src';

const config: ConsentConfig = { cookieName: 'site_consent', version: 3, maxAgeSeconds: 1000, optionalCookies: { analytics: [], marketing: [] } };

const g = globalThis as unknown as { document?: { cookie: string } };
afterEach(() => {
  delete g.document;
});

describe('cookie format', () => {
  it('round-trips every combination', () => {
    for (const analytics of [true, false])
      for (const marketing of [true, false])
        expect(readConsent(serializeConsent({ analytics, marketing }, config), config)).toEqual({ analytics, marketing });
  });
  it('rejects garbage and undefined', () => {
    for (const value of [undefined, null, 'a1', 'a2m0', 'a1m0x', 'a1m0v', 'a1m0v3 ']) expect(readConsent(value, config), String(value)).toBeNull();
  });
  it('carries the version it was answered under; an answer without one is version 1', () => {
    expect(serializeConsent({ analytics: true, marketing: false }, config)).toBe('a1m0v3');
    expect(readConsent('a1m0v4', config)).toEqual({ analytics: true, marketing: false });
    expect(readConsent('a1m0', { version: 1 })).toEqual({ analytics: true, marketing: false });
  });
  it('an answer to an older version no longer counts: the visitor is asked again', () => {
    expect(readConsent('a1m1v2', config)).toBeNull();
    expect(readConsent('a1m1', config)).toBeNull();
  });
});

describe('a visitor who has not answered', () => {
  it('opt-in: nothing optional; opt-out: everything, except marketing under Global Privacy Control', () => {
    expect(unansweredConsent('opt-in', false)).toEqual({ analytics: false, marketing: false });
    expect(unansweredConsent('opt-in', true)).toEqual({ analytics: false, marketing: false });
    expect(unansweredConsent('opt-out', false)).toEqual({ analytics: true, marketing: true });
    expect(unansweredConsent('opt-out', true)).toEqual({ analytics: true, marketing: false });
    expect(defaultSignal('opt-in')).toBe('denied');
    expect(defaultSignal('opt-out')).toBe('granted');
  });
});

describe('consentModeParams', () => {
  it('maps analytics → analytics_storage (+ personalization) and marketing → the three ad signals; functionality always granted', () => {
    expect(consentModeParams({ analytics: true, marketing: false })).toEqual({
      analytics_storage: 'granted',
      ad_storage: 'denied',
      ad_user_data: 'denied',
      ad_personalization: 'denied',
      functionality_storage: 'granted',
      personalization_storage: 'granted',
    });
    expect(consentModeParams({ analytics: false, marketing: true })).toEqual({
      analytics_storage: 'denied',
      ad_storage: 'granted',
      ad_user_data: 'granted',
      ad_personalization: 'granted',
      functionality_storage: 'granted',
      personalization_storage: 'denied',
    });
  });
});

describe('getStoredConsent', () => {
  it("reads the site's cookie from document.cookie, null without a document or a decision", () => {
    expect(getStoredConsent(config)).toBeNull();
    g.document = { cookie: 'other=1; site_consent=a1m0v3; x=y' };
    expect(getStoredConsent(config)).toEqual({ analytics: true, marketing: false });
    // Another site's cookie, or a longer name ending in ours, is not ours.
    g.document = { cookie: 'pz_consent=a1m1v3; my_site_consent=a1m1v3' };
    expect(getStoredConsent(config)).toBeNull();
  });
});

it('the server sets the same cookie, readable by scripts, for the whole period', () => {
  expect(consentCookie({ analytics: true, marketing: true }, config, { secure: true })).toEqual({
    name: 'site_consent',
    value: 'a1m1v3',
    options: { path: '/', maxAge: 1000, sameSite: 'lax', secure: true },
  });
});

describe('effectiveConsent: what applies to a visitor now', () => {
  it('the stored answer, else the rule for no answer', () => {
    const stored = { analytics: true, marketing: false };
    expect(effectiveConsent(stored, 'opt-in', false)).toEqual(stored);
    expect(effectiveConsent(null, 'opt-in', true)).toEqual({ analytics: false, marketing: false });
    expect(effectiveConsent(null, 'opt-out', false)).toEqual({ analytics: true, marketing: true });
  });
  it('in an opt-out model Global Privacy Control turns marketing off, also over a stored yes, unless the site chose answer-wins', () => {
    const yes = { analytics: true, marketing: true };
    expect(effectiveConsent(yes, 'opt-out', true)).toEqual({ analytics: true, marketing: false });
    expect(effectiveConsent(yes, 'opt-out', true, { globalPrivacyControl: 'signal-wins' })).toEqual({ analytics: true, marketing: false });
    expect(effectiveConsent(yes, 'opt-out', true, { globalPrivacyControl: 'answer-wins' })).toEqual(yes);
    expect(effectiveConsent(null, 'opt-out', true, { globalPrivacyControl: 'answer-wins' })).toEqual({ analytics: true, marketing: false });
    // Opt-in: a yes was asked for and given; the signal does not undo it.
    expect(effectiveConsent(yes, 'opt-in', true)).toEqual(yes);
  });
});

describe('assertConsentConfig', () => {
  it('checks the fields it is given and nothing else', () => {
    expect(() => assertConsentConfig({})).not.toThrow();
    expect(() => assertConsentConfig(config)).not.toThrow();
    expect(() => assertConsentConfig({ cookieName: '__Host-consent' })).not.toThrow();
    expect(() => assertConsentConfig({ cookieName: '' })).toThrow(/plain name/);
    expect(() => assertConsentConfig({ cookieName: 'a;b' })).toThrow(/plain name/);
    expect(() => assertConsentConfig({ version: -1 })).toThrow(/version/);
    expect(() => assertConsentConfig({ maxAgeSeconds: 0 })).toThrow(/maxAgeSeconds/);
  });
  it('a pattern that remembers where it last matched is refused: it would skip every other cookie', () => {
    expect(() => assertConsentConfig({ optionalCookies: { analytics: [], marketing: [{ pattern: /^_fbp$/y, setBy: 'Meta' }] } })).toThrow(/g or y flag/);
  });
  it('the readers refuse a name that is not a plain name instead of building a broken pattern from it', () => {
    g.document = { cookie: 'x=1' };
    expect(() => getStoredConsent({ cookieName: 'a(b', version: 1 })).toThrow(/plain name/);
    expect(() => consentCookie({ analytics: true, marketing: true }, { ...config, cookieName: 'a b' }, { secure: true })).toThrow(/plain name/);
  });
});
