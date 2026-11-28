import { afterEach, describe, expect, it, vi } from 'vitest';
import { consentModeParams, createConsent, type ConsentConfig, type ConsentState } from '../src';
import { installBrowser, settle, type FakeBrowser } from './helpers';

const config: ConsentConfig = {
  cookieName: 'site_consent',
  version: 1,
  maxAgeSeconds: 15552000,
  optionalCookies: {
    analytics: [{ pattern: /^_ga(?:_.+)?$/, setBy: 'Google Analytics' }],
    marketing: [{ pattern: /^_fbp$/, setBy: 'Meta' }, { pattern: /^app_ads$/, setBy: 'An ad tag', paths: ['/', '/app'] }],
  },
};
const YES: ConsentState = { analytics: true, marketing: true };
const NO: ConsentState = { analytics: false, marketing: false };

let b: FakeBrowser;
afterEach(() => b?.uninstall());

describe('apply', () => {
  it("pushes a gtag consent update, runs the site's hook, writes the cookie and the memory, notifies — in that order", () => {
    b = installBrowser();
    const order: string[] = [];
    const consent = createConsent(config, { onApply: (s, cause) => order.push(`hook:${b.dataLayer.length}:${s.analytics}:${cause}`) });
    const unsubscribe = consent.subscribe((s) => order.push(`listener:${b.jar.get('site_consent')}:${b.store.get('site_consent')}:${s.analytics}`));
    consent.apply({ analytics: true, marketing: false });
    unsubscribe();
    expect(b.commands()).toEqual([['consent', 'update', consentModeParams({ analytics: true, marketing: false })]]);
    expect(b.writes).toEqual(['site_consent=a1m0v1; path=/; max-age=15552000; samesite=lax']);
    expect(order).toEqual(['hook:1:true:answer', 'listener:a1m0v1:a1m0v1:true']);
    consent.apply(NO);
    expect(order).toHaveLength(3); // unsubscribed: the hook only
    expect(consent.stored()).toEqual(NO);
  });

  it("a refusal undoes an earlier yes: the refused purpose's cookies go, on the host and its parent domain and on each listed path, and nothing else", () => {
    b = installBrowser({ cookies: '_ga=GA1.1.1; _ga_ABC=GS1; _fbp=fb.1; app_ads=x; session=S; site_consent=a1m1v1' });
    const consent = createConsent(config);
    consent.apply({ analytics: true, marketing: false });
    expect(b.writes.slice(0, -1)).toEqual([
      '_fbp=; path=/; max-age=0',
      '_fbp=; path=/; max-age=0; domain=.www.example.com',
      '_fbp=; path=/; max-age=0; domain=.example.com',
      'app_ads=; path=/; max-age=0',
      'app_ads=; path=/; max-age=0; domain=.www.example.com',
      'app_ads=; path=/; max-age=0; domain=.example.com',
      'app_ads=; path=/app; max-age=0',
      'app_ads=; path=/app; max-age=0; domain=.www.example.com',
      'app_ads=; path=/app; max-age=0; domain=.example.com',
    ]);
    expect([...b.jar.keys()].sort()).toEqual(['_ga', '_ga_ABC', 'session', 'site_consent']);
    b.writes.length = 0;
    consent.apply(YES);
    expect(b.writes).toHaveLength(1);
  });
});

describe('a failing site hook never stops a decision', () => {
  it('a hook that throws on a refusal: the refusal is still stored, cleaned up after, announced and recorded, and the failure is reported', async () => {
    b = installBrowser({ cookies: '_ga=GA1.1.1; site_consent=a1m1v1' });
    b.store.set('site_consent', 'a1m1v1');
    const onError = vi.fn();
    const record = vi.fn().mockResolvedValue({ ok: true });
    const heard = vi.fn();
    const consent = createConsent(config, { onApply: () => { throw new Error('analytics SDK is not there'); }, record, onError });
    consent.subscribe(() => { throw new Error('a subscriber broke'); });
    consent.subscribe(heard);
    expect(() => consent.answer(NO, 'settings')).not.toThrow();
    expect(b.jar.get('site_consent')).toBe('a0m0v1');
    expect(b.store.get('site_consent')).toBe('a0m0v1');
    expect(b.jar.has('_ga')).toBe(false);
    expect(heard).toHaveBeenCalledWith(NO);
    expect(record).toHaveBeenCalledWith(NO, 'settings');
    expect(onError.mock.calls.map(([error, step]) => [String(error), step])).toEqual([
      ['Error: analytics SDK is not there', 'onApply'],
      ['Error: a subscriber broke', 'subscriber'],
    ]);
    await settle();
    expect(consent.stored()).toEqual(NO);
  });

  it('an error hook that throws changes nothing either', () => {
    b = installBrowser();
    const consent = createConsent(config, { onApply: () => { throw new Error('x'); }, onError: () => { throw new Error('y'); } });
    expect(() => consent.apply(NO)).not.toThrow();
    expect(b.jar.get('site_consent')).toBe('a0m0v1');
  });
});

describe('the record', () => {
  it('applies the answer, then tells the server what was answered and where', () => {
    b = installBrowser();
    const record = vi.fn().mockResolvedValue({ ok: true, status: 204 });
    const onError = vi.fn();
    createConsent(config, { record, onError }).answer(NO, 'banner');
    expect(b.jar.get('site_consent')).toBe('a0m0v1');
    expect(record).toHaveBeenCalledWith(NO, 'banner');
    expect(onError).not.toHaveBeenCalled();
  });

  it('a record that is lost is reported — offline, a thrown hook, or a server that says no — and the answer stands', async () => {
    b = installBrowser();
    const onError = vi.fn();
    createConsent(config, { record: () => Promise.reject(new Error('offline')), onError }).answer(YES, 'banner');
    createConsent(config, { record: () => { throw new Error('no fetch'); }, onError }).answer(YES, 'banner');
    createConsent(config, { record: () => Promise.resolve({ ok: false, status: 403 }), onError }).answer(YES, 'banner');
    await settle();
    expect(onError.mock.calls.map(([error, step]) => [String(error), step])).toEqual([
      ['Error: no fetch', 'record'],
      ['Error: offline', 'record'],
      ['Error: consent record was refused (403)', 'record'],
    ]);
    expect(b.jar.get('site_consent')).toBe('a1m1v1');
  });
});

describe('an older answer can never come back', () => {
  // The server sets the cookie when it has recorded an answer. Its responses
  // can arrive in any order; each one overwrites the cookie with ITS answer.
  const serverSetsCookie = (value: string) => b.jar.set('site_consent', value);

  it('yes, then a quick no, and the yes is recorded last: the cookie is put back to no as that response lands', async () => {
    b = installBrowser();
    const responses: (() => void)[] = [];
    const record = (state: ConsentState) =>
      new Promise((resolve) => responses.push(() => { serverSetsCookie(`a${+state.analytics}m${+state.marketing}v1`); resolve({ ok: true }); }));
    const consent = createConsent(config, { record });
    consent.answer(YES, 'banner');
    consent.answer(NO, 'settings');
    responses[1](); // the no is recorded first…
    await settle();
    responses[0](); // …and the yes lands last
    expect(b.jar.get('site_consent')).toBe('a1m1v1'); // what the response did
    await settle();
    expect(b.jar.get('site_consent')).toBe('a0m0v1');
    expect(consent.stored()).toEqual(NO);
  });

  it('the visitor had already left the page when the late yes landed: the next page reads the no, and puts the cookie right', () => {
    b = installBrowser({ cookies: 'site_consent=a1m1v1' }); // the late response's cookie
    b.store.set('site_consent', 'a0m0v1'); // what the browser remembers was answered last
    const consent = createConsent(config);
    expect(consent.stored()).toEqual(NO); // before anything repaired the cookie
    expect(consent.start('opt-in')).toEqual(NO);
    expect(b.jar.get('site_consent')).toBe('a0m0v1');
    expect(b.writes).toEqual(['site_consent=a0m0v1; path=/; max-age=15552000; samesite=lax']);
    expect(consent.reconcile()).toBe(false); // nothing left to do
  });

  it('two tabs: a yes here, a no in the other tab, and this tab’s record lands last', async () => {
    b = installBrowser();
    let respond = () => {};
    const consent = createConsent(config, { record: () => new Promise((resolve) => { respond = () => { serverSetsCookie('a1m1v1'); resolve({ ok: true }); }; }) });
    consent.answer(YES, 'banner');
    b.otherTab('site_consent', 'a0m0v1');
    respond();
    await settle();
    expect(b.jar.get('site_consent')).toBe('a0m0v1');
  });

  it('the memory only corrects a cookie that exists: when the cookie has ended, so has the answer', () => {
    b = installBrowser();
    b.store.set('site_consent', 'a1m1v1');
    const consent = createConsent(config);
    expect(consent.stored()).toBeNull();
    expect(consent.reconcile()).toBe(false);
    expect(b.store.has('site_consent')).toBe(false);
    expect(b.writes).toHaveLength(0);
  });

  it('a memory from an older version, or junk, corrects nothing', () => {
    b = installBrowser({ cookies: 'site_consent=a0m0v2' });
    b.store.set('site_consent', 'a1m1v1');
    const consent = createConsent({ ...config, version: 2 });
    expect(consent.stored()).toEqual(NO);
    expect(consent.reconcile()).toBe(false);
    b.store.set('site_consent', '<script>');
    expect(consent.stored()).toEqual(NO);
  });

  it('when the memory cannot be written, an older one is removed, so it cannot outrank the cookie; the failure is reported', () => {
    b = installBrowser({ cookies: 'site_consent=a1m1v1' });
    b.store.set('site_consent', 'a1m1v1');
    const onError = vi.fn();
    const consent = createConsent(config, { onError });
    b.failNextStore();
    consent.apply(NO);
    expect(b.store.has('site_consent')).toBe(false);
    expect(consent.stored()).toEqual(NO);
    expect(onError).toHaveBeenCalledWith(expect.any(Error), 'storage');
  });

  it('a browser with no storage at all works on the cookie alone', () => {
    b = installBrowser({ storage: false });
    const consent = createConsent(config);
    expect(() => consent.apply(YES)).not.toThrow();
    expect(consent.stored()).toEqual(YES);
    expect(consent.reconcile()).toBe(false);
  });
});

describe('start: every tool begins from the decision the tags began from', () => {
  it('a returning refusal reaches the site’s tools at page start, without being stored or recorded again', () => {
    b = installBrowser({ cookies: 'site_consent=a0m0v1' });
    const onApply = vi.fn();
    const record = vi.fn();
    const consent = createConsent(config, { onApply, record });
    expect(consent.start('opt-in')).toEqual(NO);
    expect(onApply).toHaveBeenCalledWith(NO, 'start');
    expect(b.writes).toHaveLength(0);
    expect(record).not.toHaveBeenCalled();
  });

  it('a visitor who has not answered: nothing in an opt-in model, everything in an opt-out one — except marketing under Global Privacy Control', () => {
    b = installBrowser();
    const onApply = vi.fn();
    expect(createConsent(config, { onApply }).start('opt-in')).toEqual(NO);
    expect(createConsent(config, { onApply }).start('opt-out')).toEqual(YES);
    b.uninstall();
    b = installBrowser({ gpc: true });
    expect(createConsent(config, { onApply }).start('opt-out')).toEqual({ analytics: true, marketing: false });
    expect(onApply.mock.calls.map(([, cause]) => cause)).toEqual(['start', 'start', 'start']);
  });

  it('Global Privacy Control also wins over a stored yes in an opt-out model, unless the site chose otherwise', () => {
    b = installBrowser({ cookies: 'site_consent=a1m1v1', gpc: true });
    expect(createConsent(config).effective('opt-out')).toEqual({ analytics: true, marketing: false });
    expect(createConsent({ ...config, globalPrivacyControl: 'answer-wins' }).effective('opt-out')).toEqual(YES);
    expect(createConsent(config).effective('opt-in')).toEqual(YES);
  });

  it('a failing hook at start is reported and start still answers', () => {
    b = installBrowser({ cookies: 'site_consent=a1m0v1' });
    const onError = vi.fn();
    const consent = createConsent(config, { onApply: () => { throw new Error('not loaded yet'); }, onError });
    expect(consent.start('opt-in')).toEqual({ analytics: true, marketing: false });
    expect(onError).toHaveBeenCalledWith(expect.any(Error), 'onApply');
  });

  it('pushes an all-denied default (and the stored decision) only when no default exists yet', () => {
    b = installBrowser({ cookies: 'site_consent=a1m0' });
    const consent = createConsent(config);
    consent.start('opt-in');
    expect(b.commands()).toEqual([
      ['consent', 'default', expect.objectContaining({ ad_storage: 'denied', analytics_storage: 'denied', security_storage: 'granted', wait_for_update: 500 })],
      ['consent', 'update', consentModeParams({ analytics: true, marketing: false })],
    ]);
    consent.ensureDefault();
    expect(b.commands()).toHaveLength(2);
  });
});

describe('another tab', () => {
  it('an answer there reaches this tab’s tags, tools and subscribers at once, and writes nothing here', () => {
    b = installBrowser({ cookies: 'site_consent=a1m1v1' });
    const onApply = vi.fn();
    const heard = vi.fn();
    const record = vi.fn();
    const consent = createConsent(config, { onApply, record });
    consent.subscribe(heard);
    b.otherTab('site_consent', 'a0m0v1');
    expect(b.commands()).toEqual([['consent', 'update', consentModeParams(NO)]]);
    expect(onApply).toHaveBeenCalledWith(NO, 'other-tab');
    expect(heard).toHaveBeenCalledWith(NO);
    expect(b.writes).toHaveLength(0);
    expect(record).not.toHaveBeenCalled();
    // Someone else's key, or a value that is not an answer, is not ours.
    b.otherTab('other', 'a1m1v1');
    b.otherTab('site_consent', 'junk');
    expect(heard).toHaveBeenCalledTimes(1);
  });
});

it('"Cookie settings" reaches whoever is subscribed, on this site only', () => {
  b = installBrowser();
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

describe('a config that would misbehave is refused when the controller is made', () => {
  it('cookie name, version, lifetime, patterns, paths, policy', () => {
    const make = (change: Partial<ConsentConfig>) => () => createConsent({ ...config, ...change });
    expect(make({ cookieName: 'a b' })).toThrow(/plain name/);
    expect(make({ cookieName: 'a.b(c)' })).toThrow(/plain name/);
    expect(make({ version: 0 })).toThrow(/version/);
    expect(make({ version: 1.5 })).toThrow(/version/);
    expect(make({ maxAgeSeconds: -1 })).toThrow(/maxAgeSeconds/);
    expect(make({ optionalCookies: { analytics: [{ pattern: /^_ga/g, setBy: 'x' }], marketing: [] } })).toThrow(/g or y flag/);
    expect(make({ optionalCookies: { analytics: [{ pattern: /^_ga/, setBy: 'x', paths: ['app'] }], marketing: [] } })).toThrow(/does not start with/);
    expect(make({ globalPrivacyControl: 'sometimes' as never })).toThrow(/policy/);
    expect(make({})).not.toThrow();
  });
});
