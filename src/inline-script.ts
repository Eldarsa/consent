import { defaultSignal, type ConsentConfig, type ConsentModel } from './state';

/**
 * The Consent Mode DEFAULT plus the visitor's stored decision, as the body
 * of an inline <script> for the page's <head>, BEFORE the tag manager's
 * loader. It cannot import anything, so it re-implements the cookie parser
 * (the tests assert both parsers agree). When a stored decision exists it is
 * applied synchronously after the default, so tags never observe a
 * denied→granted flip on a returning visit.
 *
 * The default follows the model: denied for opt-in, granted for opt-out. An
 * unanswered visitor in an opt-out market whose browser sends Global Privacy
 * Control has refused marketing. security_storage is always granted.
 *
 * `firstPush` is put on the data layer before anything else — what the
 * site's container needs to know from the first event (a market, a currency).
 */
export function consentDefaultScript(
  config: Pick<ConsentConfig, 'cookieName' | 'version'>,
  model: ConsentModel,
  firstPush?: Record<string, unknown>,
): string {
  if (!/^[\w-]+$/.test(config.cookieName)) throw new Error(`consent cookie name ${config.cookieName} is not a plain name`);
  const d = JSON.stringify(defaultSignal(model));
  const update = (a: string, m: string) =>
    `gtag("consent","update",{analytics_storage:${a},ad_storage:${m},ad_user_data:${m},ad_personalization:${m},functionality_storage:"granted",personalization_storage:${a}});`;
  return [
    'window.dataLayer=window.dataLayer||[];',
    ...(firstPush ? [`window.dataLayer.push(${JSON.stringify(firstPush).replace(/</g, '\\u003c')});`] : []),
    'function gtag(){dataLayer.push(arguments)}',
    `gtag("consent","default",{ad_personalization:${d},ad_storage:${d},ad_user_data:${d},analytics_storage:${d},functionality_storage:${d},personalization_storage:${d},security_storage:"granted",wait_for_update:500});`,
    `var m=document.cookie.match(/(?:^|; )${config.cookieName}=a([01])m([01])(?:v(\\d+))?(?:;|$)/);`,
    `if(m&&+(m[3]||1)>=${config.version}){var a=m[1]==="1"?"granted":"denied",d=m[2]==="1"?"granted":"denied";${update('a', 'd')}}`,
    ...(model === 'opt-out' ? [`else if(navigator.globalPrivacyControl===true){${update('"granted"', '"denied"')}}`] : []),
    'gtag("set","ads_data_redaction",true);',
    'gtag("set","url_passthrough",false);',
  ].join('');
}
