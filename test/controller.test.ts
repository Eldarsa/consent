import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { consentModeParams, createConsent, type ConsentConfig, type ConsentState } from '../src';
import { flags, installBrowser, maxAgeOf, settle, type FakeBrowser } from './helpers';

const LIFE = 15552000; // six months, in seconds
const config: ConsentConfig = {
  cookieName: 'site_consent',
  version: 1,
  maxAgeSeconds: LIFE,
  optionalCookies: {
    analytics: [{ pattern: /^_ga(?:_.+)?$/, setBy: 'Google Analytics' }],
    marketing: [
      { pattern: /^_fbp$/, setBy: 'Meta' },
      { name: 'app_ads', setBy: 'An ad tag', paths: ['/app'] },
    ],
  },
};
const YES: ConsentState = { analytics: true, marketing: true };
const NO: ConsentState = { analytics: false, marketing: false };
const NOW = 1_800_000_000_000;
const DAY = 86_400_000;
/** A stored value for an answer given `ago` ms before NOW. */
const stored = (f: string, ago = 0) => `${f}t${NOW - ago}`;

let b: FakeBrowser;
beforeEach(() => {
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
});
afterEach(() => {
  b?.uninstall();
  vi.useRealTimers();
});

describe('apply', () => {
  it("pushes a gtag consent update, runs the site's hook, writes the cookie and the memory with the moment of the answer, notifies — in that order", () => {
    b = installBrowser();
    const order: string[] = [];
    const consent = createConsent(config, { onApply: (s, cause) => order.push(`hook:${b.dataLayer.length}:${s.analytics}:${cause}`) });
    const unsubscribe = consent.subscribe((s) => order.push(`listener:${b.jar.get('site_consent')}:${b.store.get('site_consent')}:${s.analytics}`));
    consent.apply({ analytics: true, marketing: false });
    unsubscribe();
    expect(b.commands()).toEqual([['consent', 'update', consentModeParams({ analytics: true, marketing: false })]]);
    // (before it: the by-name marketing cookie being removed, seen or not)
    expect(b.writes.at(-1)).toBe(`site_consent=a1m0v1t${NOW}; path=/; max-age=${LIFE}; samesite=lax`);
    expect(order).toEqual(['hook:1:true:answer', `listener:a1m0v1t${NOW}:a1m0v1t${NOW}:true`]);
    consent.apply(NO);
    expect(order).toHaveLength(3); // unsubscribed: the hook only
    expect(consent.stored()).toEqual(NO);
  });

  it("a refusal undoes an earlier yes: the refused purpose's cookies go, on the host and its parent domain, and nothing else", () => {
    b = installBrowser({ cookies: `_ga=GA1.1.1; _ga_ABC=GS1; _fbp=fb.1; session=S; site_consent=${stored('a1m1v1')}` });
    const consent = createConsent(config);
    consent.apply({ analytics: true, marketing: false });
    expect(b.writes.filter((w) => w.startsWith('_fbp='))).toEqual([
      '_fbp=; path=/; max-age=0',
      '_fbp=; path=/; max-age=0; domain=.www.example.com',
      '_fbp=; path=/; max-age=0; domain=.example.com',
    ]);
    expect([...b.jar.keys()].sort()).toEqual(['_ga', '_ga_ABC', 'session', 'site_consent']);
    b.writes.length = 0;
    consent.apply(YES);
    expect(b.writes).toHaveLength(1);
  });

  it('a cookie listed by name is removed on its paths even though this page cannot see it', () => {
    // On "/", a cookie set on /app is not in document.cookie at all.
    b = installBrowser({ cookies: `site_consent=${stored('a1m1v1')}` });
    createConsent(config).apply({ analytics: true, marketing: false });
    expect(b.writes.filter((w) => w.startsWith('app_ads='))).toEqual([
      'app_ads=; path=/app; max-age=0',
      'app_ads=; path=/app; max-age=0; domain=.www.example.com',
      'app_ads=; path=/app; max-age=0; domain=.example.com',
    ]);
  });
});

describe('nothing a site or a browser throws stops a decision', () => {
  it('a hook that throws on a refusal: the refusal is still stored, cleaned up after, announced and recorded, and the failure is reported', async () => {
    b = installBrowser({ cookies: `_ga=GA1.1.1; site_consent=${stored('a1m1v1', DAY)}` });
    b.store.set('site_consent', stored('a1m1v1', DAY));
    const onError = vi.fn();
    const record = vi.fn().mockResolvedValue({ ok: true });
    const heard = vi.fn();
    const consent = createConsent(config, { onApply: () => { throw new Error('analytics SDK is not there'); }, record, onError });
    consent.subscribe(() => { throw new Error('a subscriber broke'); });
    consent.subscribe(heard);
    expect(() => consent.answer(NO, 'settings')).not.toThrow();
    expect(b.jar.get('site_consent')).toBe(stored('a0m0v1'));
    expect(b.store.get('site_consent')).toBe(stored('a0m0v1'));
    expect(b.jar.has('_ga')).toBe(false);
    expect(heard).toHaveBeenCalledWith(NO);
    expect(record).toHaveBeenCalledWith(NO, 'settings', NOW);
    expect(onError.mock.calls.map(([error, step]) => [String(error), step])).toEqual([
      ['Error: analytics SDK is not there', 'onApply'],
      ['Error: a subscriber broke', 'subscriber'],
    ]);
    await settle();
    expect(consent.stored()).toEqual(NO);
  });

  it('a browser that refuses cookie writes: tags, hooks, subscribers and the record still get the answer, and the site is told it may not have been kept', async () => {
    b = installBrowser();
    b.failCookieWrites();
    const onApply = vi.fn();
    const onError = vi.fn();
    const heard = vi.fn();
    const record = vi.fn().mockResolvedValue({ ok: true });
    const consent = createConsent(config, { onApply, record, onError });
    consent.subscribe(heard);
    expect(() => consent.answer(NO, 'banner')).not.toThrow();
    expect(b.commands()).toEqual([['consent', 'update', consentModeParams(NO)]]);
    expect(onApply).toHaveBeenCalledWith(NO, 'answer');
    expect(heard).toHaveBeenCalledWith(NO);
    expect(record).toHaveBeenCalledWith(NO, 'banner', NOW);
    // Both the clean-up and the cookie itself were refused.
    expect(onError.mock.calls.map(([, step]) => step)).toEqual(['storage', 'storage']);
    expect(b.jar.has('site_consent')).toBe(false);
  });

  it('an error hook that throws changes nothing either', () => {
    b = installBrowser();
    const consent = createConsent(config, { onApply: () => { throw new Error('x'); }, onError: () => { throw new Error('y'); } });
    expect(() => consent.apply(NO)).not.toThrow();
    expect(flags(b.jar.get('site_consent'))).toBe('a0m0v1');
  });
});

describe('the record', () => {
  it('applies the answer, then tells the server what was answered, where and when; nothing the server answers touches the stored answer', async () => {
    b = installBrowser();
    const record = vi.fn().mockResolvedValue({ ok: true, status: 204 });
    const onError = vi.fn();
    createConsent(config, { record, onError }).answer(NO, 'banner');
    expect(record).toHaveBeenCalledWith(NO, 'banner', NOW);
    const written = [...b.writes];
    await settle();
    expect(b.writes).toEqual(written);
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
    expect(flags(b.jar.get('site_consent'))).toBe('a1m1v1');
  });
});

describe('two copies of an answer: the later one is the answer', () => {
  it('a page response that was already on its way put an older answer back in the cookie: the memory holds the later no, which is read and put back', () => {
    b = installBrowser({ cookies: `site_consent=${stored('a1m1v1', 5000)}` }); // the yes, as that response re-set it
    b.store.set('site_consent', stored('a0m0v1', 1000)); // the no, answered after it in the other tab
    const consent = createConsent(config);
    expect(consent.stored()).toEqual(NO); // before anything repaired the cookie
    expect(consent.start('opt-in')).toEqual(NO);
    expect(b.jar.get('site_consent')).toBe(stored('a0m0v1', 1000));
    expect(consent.reconcile()).toBe(false); // nothing left to do
  });

  it('the repair gives the cookie what is left of that answer’s life, never a fresh one', () => {
    b = installBrowser({ cookies: `site_consent=${stored('a1m1v1', 101 * DAY)}` });
    b.store.set('site_consent', stored('a0m0v1', 100 * DAY));
    createConsent(config).start('opt-in');
    expect(b.writes).toHaveLength(1);
    expect(maxAgeOf(b.writes[0])).toBe(LIFE - (100 * DAY) / 1000);
  });

  it('a memory OLDER than the cookie corrects nothing: the cookie is the later answer', () => {
    b = installBrowser({ cookies: `site_consent=${stored('a0m0v1', 1000)}` });
    b.store.set('site_consent', stored('a1m1v1', 5000));
    const consent = createConsent(config);
    expect(consent.stored()).toEqual(NO);
    expect(consent.reconcile()).toBe(false);
    expect(b.writes).toHaveLength(0);
  });

  it('an answer past its life does not count, and cannot be revived by either copy', () => {
    const old = stored('a1m1v1', LIFE * 1000 + DAY);
    // The cookie itself is past its life (a browser that kept it too long).
    b = installBrowser({ cookies: `site_consent=${old}` });
    expect(createConsent(config).stored()).toBeNull();
    b.uninstall();
    // A current cookie, and a memory past its life: the memory corrects nothing and is thrown away.
    b = installBrowser({ cookies: `site_consent=${stored('a0m0v1', DAY)}` });
    b.store.set('site_consent', old);
    const consent = createConsent(config);
    expect(consent.stored()).toEqual(NO);
    expect(consent.reconcile()).toBe(false);
    expect(b.store.has('site_consent')).toBe(false);
    expect(b.writes).toHaveLength(0);
  });

  it('the memory only corrects a cookie that exists: when the cookie has ended, so has the answer', () => {
    b = installBrowser();
    b.store.set('site_consent', stored('a1m1v1', DAY));
    const consent = createConsent(config);
    expect(consent.stored()).toBeNull();
    expect(consent.reconcile()).toBe(false);
    expect(b.store.has('site_consent')).toBe(false);
    expect(b.writes).toHaveLength(0);
  });

  it('a memory from an older version, or junk, corrects nothing', () => {
    b = installBrowser({ cookies: `site_consent=${stored('a0m0v2', DAY)}` });
    b.store.set('site_consent', stored('a1m1v1'));
    const consent = createConsent({ ...config, version: 2 });
    expect(consent.stored()).toEqual(NO);
    expect(consent.reconcile()).toBe(false);
    b.store.set('site_consent', '<script>');
    expect(consent.stored()).toEqual(NO);
  });

  it('values from before answers carried their moment still count, and a new answer outranks them', () => {
    b = installBrowser({ cookies: 'site_consent=a1m1v1' });
    b.store.set('site_consent', 'a1m1v1');
    const consent = createConsent(config);
    expect(consent.stored()).toEqual(YES);
    b.jar.set('site_consent', 'a1m1v1'); // as a late response from an older deploy would leave it
    b.store.set('site_consent', stored('a0m0v1'));
    expect(consent.stored()).toEqual(NO);
  });

  it('when the memory cannot be written, an older one is removed, so it cannot be taken for the latest; the cookie was kept, so nothing is reported', () => {
    b = installBrowser({ cookies: `site_consent=${stored('a1m1v1', DAY)}` });
    b.store.set('site_consent', stored('a1m1v1', DAY));
    const onError = vi.fn();
    const consent = createConsent(config, { onError });
    b.failNextStore();
    consent.apply(NO);
    expect(b.store.has('site_consent')).toBe(false);
    expect(consent.stored()).toEqual(NO);
    expect(onError).not.toHaveBeenCalled();
  });

  it('a browser with no storage at all works on the cookie alone', () => {
    b = installBrowser({ storage: false });
    const onError = vi.fn();
    const consent = createConsent(config, { onError });
    expect(() => consent.apply(YES)).not.toThrow();
    expect(consent.stored()).toEqual(YES);
    expect(consent.reconcile()).toBe(false);
    expect(onError).not.toHaveBeenCalled();
  });

  it('site data blocked (touching localStorage throws SecurityError): page start, an answer and the next page work on the cookie alone, and nothing is reported', () => {
    b = installBrowser({ storage: 'blocked' });
    const onError = vi.fn();
    const onApply = vi.fn();
    const consent = createConsent(config, { onError, onApply });
    expect(consent.start('opt-in')).toEqual(NO);
    expect(consent.reconcile()).toBe(false);
    consent.answer(YES, 'banner');
    expect(flags(b.jar.get('site_consent'))).toBe('a1m1v1');
    expect(consent.stored()).toEqual(YES);
    // The next page in this browser.
    const next = createConsent(config, { onError });
    expect(next.start('opt-in')).toEqual(YES);
    expect(onError).not.toHaveBeenCalled();
  });

  it('a browser that blocks cookies without a word: the answer is in force on this page, and the site is told it was not kept — once per answer, never on page start', () => {
    b = installBrowser();
    b.dropCookieWrites();
    const onError = vi.fn();
    const heard = vi.fn();
    const consent = createConsent(config, { onError });
    consent.subscribe(heard);
    consent.start('opt-in');
    expect(onError).not.toHaveBeenCalled();
    consent.answer(NO, 'banner');
    expect(b.commands().at(-1)).toEqual(['consent', 'update', consentModeParams(NO)]);
    expect(heard).toHaveBeenCalledWith(NO);
    expect(onError.mock.calls.map(([e, step]) => [String(e), step])).toEqual([['Error: the browser did not keep the consent cookie (site_consent)', 'storage']]);
  });

  it('a second consent cookie that this page reads first (another path or domain) is reported too: the next page would read the old answer', () => {
    b = installBrowser({ cookies: `site_consent=${stored('a1m1v1', DAY)}` });
    const onError = vi.fn();
    const consent = createConsent(config, { onError });
    // The page's write lands, but the cookie it reads back is still the other one.
    b.dropCookieWrites();
    consent.apply(NO);
    expect(onError).toHaveBeenCalledWith(expect.any(Error), 'storage');
  });
});

describe('start: every tool begins from the decision the tags began from', () => {
  it('a returning refusal reaches the site’s tools at page start, without being stored or recorded again', () => {
    b = installBrowser({ cookies: `site_consent=${stored('a0m0v1', DAY)}` });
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

  it('a failing hook at start is reported and start still answers', () => {
    b = installBrowser({ cookies: `site_consent=${stored('a1m0v1', DAY)}` });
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

describe('Global Privacy Control in an opt-out model: the signal decides on every path, not only at page start', () => {
  const GPC_YES = { analytics: true, marketing: false };

  it('"accept all" with the signal on: tags, hooks and subscribers get marketing OFF at once; the answer is stored and recorded as given', () => {
    b = installBrowser({ gpc: true });
    const onApply = vi.fn();
    const heard = vi.fn();
    const record = vi.fn();
    const consent = createConsent(config, { onApply, record });
    consent.subscribe(heard);
    consent.start('opt-out');
    b.dataLayer.length = 0;
    consent.answer(YES, 'settings');
    expect(b.commands()).toEqual([['consent', 'update', consentModeParams(GPC_YES)]]);
    expect(onApply).toHaveBeenLastCalledWith(GPC_YES, 'answer');
    expect(heard).toHaveBeenLastCalledWith(GPC_YES);
    // What the visitor said is what is kept: turn the signal off and the yes is still theirs.
    expect(flags(b.jar.get('site_consent'))).toBe('a1m1v1');
    expect(record).toHaveBeenCalledWith(YES, 'settings', NOW);
  });

  it('with the signal on, marketing cookies are cleaned up even though the stored answer says yes', () => {
    b = installBrowser({ gpc: true, cookies: '_fbp=fb.1; _ga=GA1.1.1' });
    const consent = createConsent(config);
    consent.setModel('opt-out');
    consent.apply(YES);
    expect([...b.jar.keys()].sort()).toEqual(['_ga', 'site_consent']);
  });

  it('a yes from another tab is applied here with the signal on top', () => {
    b = installBrowser({ gpc: true });
    const onApply = vi.fn();
    const consent = createConsent(config, { onApply });
    consent.start('opt-out');
    b.dataLayer.length = 0;
    b.otherTab('site_consent', stored('a1m1v1'));
    expect(b.commands()).toEqual([['consent', 'update', consentModeParams(GPC_YES)]]);
    expect(onApply).toHaveBeenLastCalledWith(GPC_YES, 'other-tab');
  });

  it('the fallback default (a page whose inline script never ran) applies the signal too, answered or not', () => {
    b = installBrowser({ gpc: true, cookies: `site_consent=${stored('a1m1v1', DAY)}` });
    createConsent(config).start('opt-out');
    expect(b.commands().at(-1)).toEqual(['consent', 'update', consentModeParams(GPC_YES)]);
    b.uninstall();
    b = installBrowser({ gpc: true });
    createConsent(config).start('opt-out');
    expect(b.commands().at(-1)).toEqual(['consent', 'update', consentModeParams(GPC_YES)]);
  });

  it('a site that chose answer-wins, an opt-in model, or a controller nobody told the model: the answer is applied as given', () => {
    b = installBrowser({ gpc: true });
    const answerWins = createConsent({ ...config, globalPrivacyControl: 'answer-wins' });
    answerWins.start('opt-out');
    answerWins.apply(YES);
    expect(b.commands().at(-1)).toEqual(['consent', 'update', consentModeParams(YES)]);
    const optIn = createConsent(config);
    optIn.start('opt-in');
    optIn.apply(YES);
    expect(b.commands().at(-1)).toEqual(['consent', 'update', consentModeParams(YES)]);
    createConsent(config).apply(YES);
    expect(b.commands().at(-1)).toEqual(['consent', 'update', consentModeParams(YES)]);
  });

  it('effective(model) answers for any model without changing the page’s own', () => {
    b = installBrowser({ cookies: `site_consent=${stored('a1m1v1', DAY)}`, gpc: true });
    const consent = createConsent(config);
    expect(consent.effective('opt-out')).toEqual(GPC_YES);
    expect(consent.effective('opt-in')).toEqual(YES);
    consent.apply(YES); // still under the default model, opt-in
    expect(b.commands().at(-1)).toEqual(['consent', 'update', consentModeParams(YES)]);
  });
});

describe('another tab', () => {
  it('an answer there reaches this tab’s tags, tools and subscribers at once, and writes nothing here', () => {
    b = installBrowser({ cookies: `site_consent=${stored('a1m1v1', DAY)}` });
    const onApply = vi.fn();
    const heard = vi.fn();
    const record = vi.fn();
    const consent = createConsent(config, { onApply, record });
    consent.subscribe(heard);
    b.otherTab('site_consent', stored('a0m0v1'));
    expect(b.commands()).toEqual([['consent', 'update', consentModeParams(NO)]]);
    expect(onApply).toHaveBeenCalledWith(NO, 'other-tab');
    expect(heard).toHaveBeenCalledWith(NO);
    expect(b.writes).toHaveLength(0);
    expect(record).not.toHaveBeenCalled();
    // Someone else's key, or a value that is not an answer, is not ours.
    b.otherTab('other', stored('a1m1v1'));
    b.otherTab('site_consent', 'junk');
    expect(heard).toHaveBeenCalledTimes(1);
  });

  it('a controller that is thrown away stops listening and drops its subscribers', () => {
    b = installBrowser();
    const heard = vi.fn();
    const first = createConsent(config);
    first.subscribe(heard);
    expect(b.storageListenerCount()).toBe(1);
    first.dispose();
    expect(b.storageListenerCount()).toBe(0);
    createConsent(config);
    expect(b.storageListenerCount()).toBe(1);
    b.otherTab('site_consent', stored('a0m0v1'));
    expect(heard).not.toHaveBeenCalled();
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
  it('cookie name, version, lifetime, patterns, names, paths, policy', () => {
    const make = (change: Partial<ConsentConfig>) => () => createConsent({ ...config, ...change });
    const cookies = (cookie: object) => ({ optionalCookies: { analytics: [cookie as never], marketing: [] } });
    expect(make({ cookieName: 'a b' })).toThrow(/plain name/);
    expect(make({ cookieName: 'a.b(c)' })).toThrow(/plain name/);
    expect(make({ version: 0 })).toThrow(/version/);
    expect(make({ version: 1.5 })).toThrow(/version/);
    expect(make({ maxAgeSeconds: -1 })).toThrow(/maxAgeSeconds/);
    expect(make(cookies({ pattern: /^_ga/g, setBy: 'x' }))).toThrow(/g or y flag/);
    expect(make(cookies({ pattern: /^_ga/, setBy: 'x', paths: ['app'] }))).toThrow(/does not start with/);
    expect(make(cookies({ setBy: 'x' }))).toThrow(/a pattern or a name/);
    expect(make(cookies({ pattern: /^_ga/, name: '_ga', setBy: 'x' }))).toThrow(/a pattern or a name/);
    expect(make(cookies({ name: 'a=b; path=/', setBy: 'x' }))).toThrow(/plain name/);
    expect(make({ globalPrivacyControl: 'sometimes' as never })).toThrow(/policy/);
    expect(make({})).not.toThrow();
  });
});
