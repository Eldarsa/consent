import { assertConsentConfig, defaultSignal, type ConsentConfig, type ConsentModel } from './state';

/**
 * The Consent Mode DEFAULT plus the visitor's stored decision, as the body
 * of an inline <script> for the page's <head>, BEFORE the tag manager's
 * loader. It cannot import anything, so it re-implements the reader (the
 * tests assert the two agree, value by value). When a stored decision exists
 * it is applied synchronously after the default, so tags never observe a
 * denied→granted flip on a returning visit.
 *
 * It reads what `getStoredConsent` reads: the cookie, unless the browser's
 * own memory holds a later answer (state.ts: storedConsentValue) — then it
 * uses that and rewrites the cookie with it, for what is left of that
 * answer's life, so the server reads the right answer on the next request.
 * An answer older than its lifetime does not count, whichever copy holds it.
 *
 * The default follows the model: denied for opt-in, granted for opt-out. In
 * an opt-out model a browser sending Global Privacy Control has refused
 * marketing — also over a stored yes, unless the config says 'answer-wins'.
 * security_storage is always granted.
 *
 * It pushes the default only when the data layer holds none yet (the
 * controller's ensureDefault may have run first, if the framework loaded
 * this script late); the stored decision is applied either way, so the page
 * ends in the same state whichever ran first.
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
  const life = config.maxAgeSeconds * 1000;
  const d = JSON.stringify(defaultSignal(model));
  const update = (a: string, m: string) =>
    `gtag("consent","update",{analytics_storage:${a},ad_storage:${m},ad_user_data:${m},ad_personalization:${m},functionality_storage:"granted",personalization_storage:${a}});`;
  const signalWins = config.globalPrivacyControl !== 'answer-wins';
  return [
    'window.dataLayer=window.dataLayer||[];',
    ...(firstPush ? [`window.dataLayer.push(${JSON.stringify(firstPush).replace(/</g, '\\u003c')});`] : []),
    'function gtag(){dataLayer.push(arguments)}',
    // One default per page: the controller's ensureDefault (a safety net for
    // shells where this script never ran) may have got there first. A second
    // default after its update would put the tags back to the default until
    // the update below arrives again.
    'if(![].some.call(dataLayer,function(c){return c&&c[0]==="consent"&&c[1]==="default"}))' +
      `gtag("consent","default",{ad_personalization:${d},ad_storage:${d},ad_user_data:${d},analytics_storage:${d},functionality_storage:${d},personalization_storage:${d},security_storage:"granted",wait_for_update:500});`,
    // p(x): the parts of a value that still counts (right version, not past its life), else null.
    `var n=Date.now(),r=/^a([01])m([01])(?:v(\\d+))?(?:t(\\d+))?$/,p=function(x){var k=x&&x.match(r);return k&&+(k[3]||1)>=${config.version}&&!(k[4]&&n>=+k[4]+${life})?k:null};`,
    `var c=(document.cookie.match(/(?:^|; )${name}=([^;]*)/)||[])[1],m=p(c);`,
    `try{var l=localStorage.getItem("${name}"),k=p(l);if(c!==undefined&&k&&l!==c&&+(k[4]||0)>=+((c.match(r)||[])[4]||0)){m=k;document.cookie="${name}="+l+"; path=/; max-age="+(k[4]?Math.max(1,Math.floor((+k[4]+${life}-n)/1000)):${config.maxAgeSeconds})+"; samesite=lax"}}catch(e){}`,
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
