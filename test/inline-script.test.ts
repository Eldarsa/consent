import { describe, expect, it } from 'vitest';
import { consentDefaultScript, consentModeParams, effectiveConsent, readConsent, serializeConsent, unansweredConsent, type ConsentModel } from '../src';

const config = { cookieName: 'site_consent', version: 2, maxAgeSeconds: 1000 };

// Run the inline script exactly as a browser would: `window.dataLayer`, the
// free `dataLayer` identifier, `document.cookie`, `navigator` and
// `localStorage` are what it touches. `memory` is what localStorage holds
// under the cookie's name (undefined = this browser has no storage).
function load(cookie: string, opts: { model?: ConsentModel; gpc?: boolean; firstPush?: Record<string, unknown>; memory?: string | null; policy?: 'signal-wins' | 'answer-wins' } = {}) {
  const dataLayer: unknown[] = [];
  const writes: string[] = [];
  const document = {
    get cookie() { return cookie; },
    set cookie(line: string) { writes.push(line); },
  };
  const storage = opts.memory === undefined ? undefined : { getItem: (key: string) => (key === 'site_consent' ? opts.memory : null) };
  const script = consentDefaultScript({ ...config, globalPrivacyControl: opts.policy }, opts.model ?? 'opt-in', opts.firstPush);
  const args = ['window', 'document', 'dataLayer', 'navigator', ...(storage ? ['localStorage'] : [])];
  new Function(...args, script)({ dataLayer }, document, dataLayer, { globalPrivacyControl: opts.gpc === true }, ...(storage ? [storage] : []));
  const pushes = dataLayer.map((c) => (typeof c === 'object' && c !== null && 'length' in c ? Array.from(c as ArrayLike<unknown>) : [c]));
  return { pushes, writes, updates: pushes.filter((p) => p[1] === 'update') };
}
const run = (cookie: string, model: ConsentModel = 'opt-in', gpc = false, firstPush?: Record<string, unknown>) => load(cookie, { model, gpc, firstPush }).pushes;
const updates = (pushes: unknown[][]) => pushes.filter((p) => p[1] === 'update');

describe('inline consent script', () => {
  it("puts the site's first push, then the default, then nothing else for an undecided visitor", () => {
    const pushes = run('', 'opt-in', false, { market: 'gb', currency: 'GBP' });
    expect(pushes[0]).toEqual([{ market: 'gb', currency: 'GBP' }]);
    expect(pushes[1]).toEqual([
      'consent',
      'default',
      {
        ad_personalization: 'denied',
        ad_storage: 'denied',
        ad_user_data: 'denied',
        analytics_storage: 'denied',
        functionality_storage: 'denied',
        personalization_storage: 'denied',
        security_storage: 'granted',
        wait_for_update: 500,
      },
    ]);
    expect(pushes.slice(2)).toEqual([
      ['set', 'ads_data_redaction', true],
      ['set', 'url_passthrough', false],
    ]);
    // Without a first push the default comes first.
    expect(run('')[0][1]).toBe('default');
  });

  it('follows the consent model', () => {
    const pushes = run('', 'opt-out');
    expect(pushes[0]).toEqual(['consent', 'default', expect.objectContaining({ ad_storage: 'granted', analytics_storage: 'granted', security_storage: 'granted' })]);
    expect(updates(pushes)).toHaveLength(0);
  });

  it('restores a stored decision synchronously after the default, agreeing with consentModeParams', () => {
    for (const analytics of [true, false])
      for (const marketing of [true, false]) {
        const state = { analytics, marketing };
        const pushes = run(`other=1; site_consent=${serializeConsent(state, config)}; x=y`);
        expect(pushes[0][1]).toBe('default');
        expect(pushes[1]).toEqual(['consent', 'update', consentModeParams(state)]);
      }
  });

  it('reads the cookie exactly as readConsent does, version and all', () => {
    for (const value of ['a1m0', 'a1m1v1', 'a0m1v2', 'a1m1v5', 'a1m0x', 'a1m0v', 'a2m0', 'junk', '']) {
      const state = readConsent(value, config);
      expect(updates(run(`site_consent=${value}; other=1`)), value).toEqual(state ? [['consent', 'update', consentModeParams(state)]] : []);
    }
    // Another cookie whose name ends in ours is not ours.
    expect(updates(run('my_site_consent=a1m1v2'))).toHaveLength(0);
  });

  it('cannot be broken out of: the first push is escaped and the config must be sound', () => {
    expect(consentDefaultScript(config, 'opt-in', { market: '</script><script>alert(1)' })).not.toContain('</script>');
    expect(() => consentDefaultScript({ ...config, cookieName: 'a/b' }, 'opt-in')).toThrow(/plain name/);
    expect(() => consentDefaultScript({ ...config, cookieName: 'a"+alert(1)+"' }, 'opt-in')).toThrow(/plain name/);
    expect(() => consentDefaultScript({ ...config, version: Number.NaN }, 'opt-in')).toThrow(/version/);
    expect(() => consentDefaultScript({ ...config, maxAgeSeconds: 1.5 }, 'opt-in')).toThrow(/maxAgeSeconds/);
  });
});

describe('Global Privacy Control, in an opt-out site', () => {
  it('for every stored answer and every policy, the script sends exactly what effectiveConsent says', () => {
    for (const policy of ['signal-wins', 'answer-wins', undefined] as const)
      for (const gpc of [true, false])
        for (const value of ['', 'a1m1v2', 'a0m1v2', 'a1m0v2', 'a0m0v2', 'a1m1v1']) {
          const stored = readConsent(value, config);
          const sent = load(value ? `site_consent=${value}` : '', { model: 'opt-out', gpc, policy }).updates;
          const applies = effectiveConsent(stored, 'opt-out', gpc, { globalPrivacyControl: policy });
          // Unanswered with no signal is just the granted default: no update needed.
          const expected = stored || gpc ? [['consent', 'update', consentModeParams(applies)]] : [];
          expect(sent, `${policy} gpc=${gpc} cookie=${value}`).toEqual(expected);
        }
  });

  it('the signal refuses marketing for an unanswered visitor, and over a stored yes; an opt-in site is already at "no"', () => {
    expect(load('', { model: 'opt-out', gpc: true }).updates).toEqual([['consent', 'update', consentModeParams(unansweredConsent('opt-out', true))]]);
    expect(load('site_consent=a1m1v2', { model: 'opt-out', gpc: true }).updates).toEqual([['consent', 'update', consentModeParams({ analytics: true, marketing: false })]]);
    expect(load('site_consent=a1m1v2', { model: 'opt-out', gpc: true, policy: 'answer-wins' }).updates).toEqual([['consent', 'update', consentModeParams({ analytics: true, marketing: true })]]);
    expect(load('', { model: 'opt-in', gpc: true }).updates).toHaveLength(0);
    // In an opt-in site a stored yes was asked for and given: the signal changes nothing.
    expect(load('site_consent=a1m1v2', { model: 'opt-in', gpc: true }).updates).toEqual([['consent', 'update', consentModeParams({ analytics: true, marketing: true })]]);
  });
});

describe('an older answer put back by a late server response', () => {
  it("the browser's memory of the latest answer decides, and the cookie is rewritten with it before any tag loads", () => {
    const { updates: sent, writes } = load('site_consent=a1m1v2; other=1', { memory: 'a0m0v2' });
    expect(sent).toEqual([['consent', 'update', consentModeParams({ analytics: false, marketing: false })]]);
    expect(writes).toEqual(['site_consent=a0m0v2; path=/; max-age=1000; samesite=lax']);
  });

  it('agreeing memory, no memory, no storage: the cookie is read and nothing is written', () => {
    for (const memory of ['a1m1v2', null, undefined]) {
      const { updates: sent, writes } = load('site_consent=a1m1v2', { memory });
      expect(sent, String(memory)).toEqual([['consent', 'update', consentModeParams({ analytics: true, marketing: true })]]);
      expect(writes, String(memory)).toHaveLength(0);
    }
  });

  it('the memory never brings back an answer whose cookie has ended, and junk or an older version corrects nothing', () => {
    expect(load('', { memory: 'a1m1v2' })).toMatchObject({ updates: [], writes: [] });
    for (const memory of ['a1m1v1', 'junk', 'a1m1v2; path=/evil']) {
      const { updates: sent, writes } = load('site_consent=a0m0v2', { memory });
      expect(sent, memory).toEqual([['consent', 'update', consentModeParams({ analytics: false, marketing: false })]]);
      expect(writes, memory).toHaveLength(0);
    }
  });
});
