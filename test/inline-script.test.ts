import { describe, expect, it } from 'vitest';
import { consentDefaultScript, consentModeParams, effectiveConsent, readConsent, serializeConsent, unansweredConsent, type ConsentModel } from '../src';

const config = { cookieName: 'site_consent', version: 2, maxAgeSeconds: 1000 };

// Run the inline script exactly as a browser would: `window.dataLayer`, the
// free `dataLayer` identifier, `document.cookie`, `navigator` and
// `localStorage` are what it touches. `memory` is what localStorage holds
// under the cookie's name (undefined = this browser has no storage).
function load(cookie: string, opts: { model?: ConsentModel; gpc?: boolean; firstPush?: Record<string, unknown>; memory?: string | null; policy?: 'signal-wins' | 'answer-wins'; before?: unknown[] } = {}) {
  const dataLayer: unknown[] = [...(opts.before ?? [])];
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

  it('pushes no second default when one is already there (the controller ran first), and still restores the stored answer', () => {
    const earlier = ['consent', 'default', { ad_storage: 'denied', analytics_storage: 'denied' }];
    const { pushes } = load(`site_consent=${serializeConsent({ analytics: true, marketing: false }, config)}`, { before: [earlier] });
    expect(pushes.filter((p) => p[1] === 'default')).toHaveLength(1);
    expect(updates(pushes)).toEqual([['consent', 'update', consentModeParams({ analytics: true, marketing: false })]]);
    // Something else on the data layer is not a default.
    expect(load('', { before: [{ event: 'gtm.js' }, ['set', 'x', 1]] }).pushes.filter((p) => p[1] === 'default')).toHaveLength(1);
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
    const t = Date.now();
    // config.maxAgeSeconds is 1000: a value answered 2000 s ago is past its life.
    for (const value of ['a1m0', 'a1m1v1', 'a0m1v2', 'a1m1v5', 'a1m0x', 'a1m0v', 'a2m0', 'junk', '', `a1m0v2t${t}`, `a1m1v2t${t - 2_000_000}`, `a1m1v1t${t}`, 'a1m1v2t', 'a1m1v2t12x']) {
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

describe('two copies of an answer: the later one is the answer', () => {
  const t = Date.now();
  const at = (flags: string, agoSeconds: number) => `${flags}t${t - agoSeconds * 1000}`;
  const maxAge = (line: string) => Number(line.match(/max-age=(\d+)/)![1]);
  const NO = [['consent', 'update', consentModeParams({ analytics: false, marketing: false })]];
  const YES = [['consent', 'update', consentModeParams({ analytics: true, marketing: true })]];

  it("the browser's memory holds a later answer than the cookie: it decides, and the cookie is rewritten with it before any tag loads", () => {
    const { updates: sent, writes } = load(`site_consent=${at('a1m1v2', 50)}; other=1`, { memory: at('a0m0v2', 10) });
    expect(sent).toEqual(NO);
    expect(writes).toHaveLength(1);
    expect(writes[0]).toContain(`site_consent=${at('a0m0v2', 10)}; path=/; max-age=`);
    // What is left of THAT answer's life (1000 s, answered 10 s ago), not a fresh one.
    expect(maxAge(writes[0])).toBeGreaterThanOrEqual(988);
    expect(maxAge(writes[0])).toBeLessThanOrEqual(990);
  });

  it('a memory OLDER than the cookie corrects nothing: the cookie is the later answer', () => {
    expect(load(`site_consent=${at('a0m0v2', 10)}`, { memory: at('a1m1v2', 50) })).toMatchObject({ updates: NO, writes: [] });
  });

  it('agreeing memory, no memory, no storage: the cookie is read and nothing is written', () => {
    for (const memory of [at('a1m1v2', 10), null, undefined]) expect(load(`site_consent=${at('a1m1v2', 10)}`, { memory }), String(memory)).toMatchObject({ updates: YES, writes: [] });
  });

  it('an answer past its life counts for nothing, in the cookie or in the memory', () => {
    // The cookie is past its life: the visitor has not answered, as far as any tag is concerned.
    expect(load(`site_consent=${at('a1m1v2', 2000)}`)).toMatchObject({ updates: [], writes: [] });
    // A memory past its life cannot correct a current cookie.
    expect(load(`site_consent=${at('a0m0v2', 10)}`, { memory: at('a1m1v2', 2000) })).toMatchObject({ updates: NO, writes: [] });
  });

  it('the memory never brings back an answer whose cookie has ended, and junk or an older version corrects nothing', () => {
    expect(load('', { memory: at('a1m1v2', 10) })).toMatchObject({ updates: [], writes: [] });
    for (const memory of [at('a1m1v1', 1), 'junk', `${at('a1m1v2', 1)}; path=/evil`]) expect(load(`site_consent=${at('a0m0v2', 10)}`, { memory }), memory).toMatchObject({ updates: NO, writes: [] });
  });

  it('values from before answers carried their moment: a differing memory still corrects, for a full life', () => {
    const { updates: sent, writes } = load('site_consent=a1m1v2', { memory: 'a0m0v2' });
    expect(sent).toEqual(NO);
    expect(writes).toEqual(['site_consent=a0m0v2; path=/; max-age=1000; samesite=lax']);
  });

  it('for every pair of cookie and memory, the script reads what getStoredConsent reads', async () => {
    const { getStoredConsent } = await import('../src');
    const values = ['', 'a1m1v2', 'a0m0v2', at('a1m1v2', 50), at('a0m0v2', 10), at('a1m0v2', 2000), at('a1m1v1', 5), 'junk'];
    const g = globalThis as unknown as { document?: unknown; localStorage?: unknown };
    for (const cookie of values)
      for (const memory of values) {
        g.document = { cookie: cookie ? `site_consent=${cookie}` : '' };
        g.localStorage = { getItem: () => memory || null };
        const state = getStoredConsent(config);
        delete g.document;
        delete g.localStorage;
        const sent = load(cookie ? `site_consent=${cookie}` : '', { memory: memory || null }).updates;
        expect(sent, `cookie=${cookie} memory=${memory}`).toEqual(state ? [['consent', 'update', consentModeParams(state)]] : []);
      }
  });
});
