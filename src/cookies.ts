import type { ConsentConfig, ConsentState, Purpose } from './state';

/**
 * The `document.cookie` writes that remove every cookie of a refused purpose
 * from this browser. Pure: given the current cookie string and the host. A
 * tag may have set its cookie on the host or on any parent domain, and a
 * cookie can only be removed by naming the domain and path it was set on, so
 * each is expired on all of the domains, on each of its paths (`/` unless
 * the config lists others).
 *
 * What this cannot reach, and a site must handle itself where it applies:
 * cookies a script cannot see (HttpOnly, set by a server), cookies on a path
 * the config does not list, cookies of another site (a third-party iframe),
 * and anything a tag keeps outside cookies (localStorage, IndexedDB).
 */
export function refusedCookieExpiries(
  cookieString: string,
  state: ConsentState,
  hostname: string,
  optionalCookies: ConsentConfig['optionalCookies'],
): string[] {
  const refused = (Object.keys(optionalCookies) as Purpose[])
    .filter((purpose) => !state[purpose])
    .flatMap((purpose) => optionalCookies[purpose]);
  if (refused.length === 0) return [];
  const labels = hostname.split('.');
  // "www.example.com" → "", ".www.example.com", ".example.com" (a bare TLD is refused by the browser anyway).
  const domains = ['', ...labels.slice(0, -1).map((_, i) => `.${labels.slice(i).join('.')}`)];
  const names = cookieString.split('; ').map((part) => part.split('=')[0]).filter(Boolean);
  return names.flatMap((name) => {
    const paths = new Set(refused.filter(({ pattern }) => pattern.test(name)).flatMap(({ paths }) => paths ?? ['/']));
    return [...paths].flatMap((path) => domains.map((domain) => `${name}=; path=${path}; max-age=0${domain ? `; domain=${domain}` : ''}`));
  });
}
