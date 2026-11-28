import { afterEach, describe, expect, it } from 'vitest';
import {
  consentCookie,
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
