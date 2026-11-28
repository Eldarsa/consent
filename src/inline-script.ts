import { assertConsentConfig, defaultSignal, type ConsentConfig, type ConsentModel } from './state';

/**
 * The Consent Mode DEFAULT plus the visitor's stored decision, as the body
 * of an inline <script> for the page's <head>, BEFORE the tag manager's
 * loader. It cannot import anything, so it re-implements the cookie reader
 * (the tests assert the two agree, value by value). When a stored decision
 * exists it is applied synchronously after the default, so tags never
 * observe a denied→granted flip on a returning visit.
 *
 * It reads what `getStoredConsent` reads: the cookie, corrected by the
 * browser's own memory of the latest answer when a late server response has
 * put an older one back (state.ts: storedConsentValue). When it corrects, it
 * also rewrites the cookie, so the server reads the right answer on the next
 * request.
 *
 * The default follows the model: denied for opt-in, granted for opt-out. In
 * an opt-out model a browser sending Global Privacy Control has refused
 * marketing — also over a stored yes, unless the config says 'answer-wins'.
 * security_storage is always granted.
 *
 * `firstPush` is put on the data layer before anything else — what the
 * site's container needs to know from the first event (a market, a currency).
 */
export function consentDefaultScript(
  config: Pick<ConsentConfig, 'cookieName' | 'version' | 'maxAgeSeconds' | 'globalPrivacyControl'>,
  model: ConsentModel,
  firstPush?: Record<string, unknown>,
): string {
  assertConsentConfig(config);
  const name = config.cookieName;
  const d = JSON.stringify(defaultSignal(model));
  const value = 'a([01])m([01])(?:v(\\d+))?';
  const update = (a: string, m: string) =>
    `gtag("consent","update",{analytics_storage:${a},ad_storage:${m},ad_user_data:${m},ad_personalization:${m},functionality_storage:"granted",personalization_storage:${a}});`;
  const signalWins = config.globalPrivacyControl !== 'answer-wins';
  return [
    'window.dataLayer=window.dataLayer||[];',
    ...(firstPush ? [`window.dataLayer.push(${JSON.stringify(firstPush).replace(/</g, '\\u003c')});`] : []),
    'function gtag(){dataLayer.push(arguments)}',
    `gtag("consent","default",{ad_personalization:${d},ad_storage:${d},ad_user_data:${d},analytics_storage:${d},functionality_storage:${d},personalization_storage:${d},security_storage:"granted",wait_for_update:500});`,
    `var c=(document.cookie.match(/(?:^|; )${name}=([^;]*)/)||[])[1],r=/^${value}$/;`,
    `try{var l=localStorage.getItem("${name}"),k=l&&l.match(r);if(c!==undefined&&k&&l!==c&&+(k[3]||1)>=${config.version}){c=l;document.cookie="${name}="+l+"; path=/; max-age=${config.maxAgeSeconds}; samesite=lax"}}catch(e){}`,
    `var m=c&&c.match(r);if(m&&+(m[3]||1)<${config.version})m=null;`,
    ...(model === 'opt-out'
      ? [
          'var g=navigator.globalPrivacyControl===true;',
          `if(m){var a=m[1]==="1"?"granted":"denied",d=m[2]==="1"${signalWins ? '&&!g' : ''}?"granted":"denied";${update('a', 'd')}}`,
          `else if(g){${update('"granted"', '"denied"')}}`,
        ]
      : [`if(m){var a=m[1]==="1"?"granted":"denied",d=m[2]==="1"?"granted":"denied";${update('a', 'd')}}`]),
    'gtag("set","ads_data_redaction",true);',
    'gtag("set","url_passthrough",false);',
  ].join('');
}
