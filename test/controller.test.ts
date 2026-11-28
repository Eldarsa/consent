import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { consentModeParams, createConsent, type ConsentConfig } from '../src';

const config: ConsentConfig = {
  cookieName: 'site_consent',
  version: 1,
  maxAgeSeconds: 15552000,
  optionalCookies: {
    analytics: [{ pattern: /^_ga(?:_.+)?$/, setBy: 'Google Analytics' }],
    marketing: [{ pattern: /^_fbp$/, setBy: 'Meta' }],
  },
};

type W = { dataLayer: unknown[]; location?: { hostname: string } };
const g = globalThis as unknown as { window?: W; document?: { cookie: string } };
const cmds = () => g.window!.dataLayer.map((c) => Array.from(c as ArrayLike<unknown>));

beforeEach(() => {
  g.window = { dataLayer: [] };
  g.document = { cookie: '' };
});
afterEach(() => {
  delete g.window;
  delete g.document;
});

describe('apply', () => {
  it("pushes a gtag consent update, runs the site's hook, writes the cookie, notifies — in that order", () => {
    const order: string[] = [];
    const consent = createConsent(config, { onApply: (s) => order.push(`hook:${g.window!.dataLayer.length}:${s.analytics}`) });
    const unsubscribe = consent.subscribe((s) => order.push(`listener:${g.document!.cookie.includes('site_consent=a1m0v1')}:${s.analytics}`));
    consent.apply({ analytics: true, marketing: false });
    unsubscribe();
    expect(cmds()).toEqual([['consent', 'update', consentModeParams({ analytics: true, marketing: false })]]);
    expect(g.document!.cookie).toContain('site_consent=a1m0v1; path=/; max-age=15552000; samesite=lax');
    expect(order).toEqual(['hook:1:true', 'listener:true:true']);
    // Unsubscribed: a second decision reaches the hook only.
    consent.apply({ analytics: false, marketing: false });
    expect(order).toEqual(['hook:1:true', 'listener:true:true', 'hook:2:false']);
    expect(consent.stored()).toEqual({ analytics: false, marketing: false });
  });

  it("a refusal undoes an earlier yes: the refused purpose's cookies go, on the host and its parent domain, and nothing else", () => {
    const writes: string[] = [];
    g.window!.location = { hostname: 'www.example.com' };
    g.document = {
      get cookie() { return '_ga=GA1.1.1; _ga_ABC=GS1; _fbp=fb.1; session=S; site_consent=a1m1v1'; },
      set cookie(value: string) { writes.push(value); },
    };
    const consent = createConsent(config);
    consent.apply({ analytics: true, marketing: false });
    expect(writes).toEqual([
      '_fbp=; path=/; max-age=0',
      '_fbp=; path=/; max-age=0; domain=.www.example.com',
      '_fbp=; path=/; max-age=0; domain=.example.com',
      'site_consent=a1m0v1; path=/; max-age=15552000; samesite=lax',
    ]);
    writes.length = 0;
    consent.apply({ analytics: false, marketing: true });
    expect(writes.filter((w) => w.includes('max-age=0')).map((w) => w.split('=')[0])).toEqual(['_ga', '_ga', '_ga', '_ga_ABC', '_ga_ABC', '_ga_ABC']);
    writes.length = 0;
    consent.apply({ analytics: true, marketing: true });
    expect(writes).toHaveLength(1);
  });
});

describe('answer', () => {
  it('applies the answer, then tells the server what was answered and where', () => {
    const record = vi.fn().mockResolvedValue(undefined);
    const consent = createConsent(config, { record });
    consent.answer({ analytics: false, marketing: false }, 'banner');
    expect(g.document!.cookie).toContain('site_consent=a0m0v1');
    expect(record).toHaveBeenCalledWith({ analytics: false, marketing: false }, 'banner');
  });

  it('a server that fails, either way, leaves the answer applied', async () => {
    const rejected = createConsent(config, { record: () => Promise.reject(new Error('offline')) });
    expect(() => rejected.answer({ analytics: true, marketing: true }, 'settings')).not.toThrow();
    const thrown = createConsent(config, { record: () => { throw new Error('no fetch'); } });
    expect(() => thrown.answer({ analytics: true, marketing: true }, 'settings')).not.toThrow();
    await Promise.resolve();
    expect(g.document!.cookie).toContain('site_consent=a1m1v1');
  });
});

it('"Cookie settings" reaches whoever is subscribed, on this site only', () => {
  const consent = createConsent(config);
  const other = createConsent(config);
  const opened = vi.fn();
  const unsubscribe = consent.subscribeSettings(opened);
  other.openSettings();
  consent.openSettings();
  unsubscribe();
  consent.openSettings();
  expect(opened).toHaveBeenCalledTimes(1);
});

describe('ensureDefault', () => {
  it('pushes an all-denied default (and the stored decision) only when no default exists yet', () => {
    g.document!.cookie = 'site_consent=a1m0';
    const consent = createConsent(config);
    consent.ensureDefault();
    expect(cmds()).toEqual([
      ['consent', 'default', expect.objectContaining({ ad_storage: 'denied', analytics_storage: 'denied', security_storage: 'granted', wait_for_update: 500 })],
      ['consent', 'update', consentModeParams({ analytics: true, marketing: false })],
    ]);
    consent.ensureDefault();
    expect(cmds()).toHaveLength(2);
  });

  it('is a no-op when the inline script already pushed a default', () => {
    // eslint-disable-next-line prefer-rest-params
    const asArguments = function () { return arguments; } as unknown as (...cmd: unknown[]) => IArguments;
    g.window!.dataLayer.push(asArguments('consent', 'default', { ad_storage: 'denied' }));
    createConsent(config).ensureDefault();
    expect(g.window!.dataLayer).toHaveLength(1);
  });
});
