import { describe, expect, it } from 'vitest';
import { consentDefaultScript, consentModeParams, readConsent, serializeConsent, unansweredConsent, type ConsentModel } from '../src';

const config = { cookieName: 'site_consent', version: 2 };

// Run the inline script exactly as a browser would: `window.dataLayer`, the
// free `dataLayer` identifier, `document.cookie` and `navigator` are what it touches.
function run(cookie: string, model: ConsentModel = 'opt-in', gpc = false, firstPush?: Record<string, unknown>): unknown[][] {
  const dataLayer: unknown[] = [];
  const fn = new Function('window', 'document', 'dataLayer', 'navigator', consentDefaultScript(config, model, firstPush));
  fn({ dataLayer }, { cookie }, dataLayer, { globalPrivacyControl: gpc });
  return dataLayer.map((c) => (typeof c === 'object' && c !== null && 'length' in c ? Array.from(c as ArrayLike<unknown>) : [c]));
}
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

  it('Global Privacy Control refuses marketing for an unanswered visitor in an opt-out site only', () => {
    expect(run('', 'opt-out', true)[1]).toEqual(['consent', 'update', consentModeParams(unansweredConsent('opt-out', true))]);
    // An answer decides over the signal; an opt-in site is already at "no".
    expect(run('site_consent=a1m1v2', 'opt-out', true)[1]).toEqual(['consent', 'update', consentModeParams({ analytics: true, marketing: true })]);
    expect(updates(run('', 'opt-in', true))).toHaveLength(0);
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
    for (const value of ['a1m0', 'a1m1v1', 'a0m1v2', 'a1m1v5', 'a1m0x', 'a1m0v', 'a2m0', 'junk']) {
      const state = readConsent(value, config);
      expect(updates(run(`site_consent=${value}; other=1`)), value).toEqual(state ? [['consent', 'update', consentModeParams(state)]] : []);
    }
    // Another cookie whose name ends in ours is not ours.
    expect(updates(run('my_site_consent=a1m1v2'))).toHaveLength(0);
  });

  it('cannot be broken out of: the first push is escaped and the cookie name must be a plain name', () => {
    expect(consentDefaultScript(config, 'opt-in', { market: '</script><script>alert(1)' })).not.toContain('</script>');
    expect(() => consentDefaultScript({ cookieName: 'a/b', version: 1 }, 'opt-in')).toThrow(/plain name/);
  });
});
