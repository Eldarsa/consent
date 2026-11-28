import type { ConsentConfig, ConsentState, Purpose } from './state';

/**
 * The `document.cookie` writes that remove every cookie of a refused purpose
 * from this browser. Pure: given the current cookie string and the host. A
 * tag may have set its cookie on the host or on any parent domain, and a
 * cookie can only be removed by naming the domain and path it was set on, so
 * each is expired on all of the domains, on each of its paths (`/` unless
 * the config lists others).
 *
 * A cookie listed by `pattern` has to be seen to be removed, and a page only
 * sees cookies whose path covers its own address. A cookie listed by `name`
 * is removed on its listed paths whether this page can see it or not.
 *
 * What this cannot reach, and a site must handle itself where it applies:
 * cookies marked HttpOnly (a script cannot see or write them; a cookie a
 * server set WITHOUT that mark is an ordinary cookie and is removed like any
 * other), cookies on a path the config does not list, cookies of another
 * site (a third-party iframe), and anything a tag keeps outside cookies
 * (localStorage, IndexedDB).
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
  const seen = cookieString.split('; ').map((part) => part.split('=')[0]).filter(Boolean);
  // name → the paths to expire it on
  const targets = new Map<string, Set<string>>();
  const add = (name: string, paths: readonly string[] | undefined) => {
    const set = targets.get(name) ?? new Set<string>();
    for (const path of paths ?? ['/']) set.add(path);
    targets.set(name, set);
  };
  for (const cookie of refused) {
    if (cookie.name !== undefined) add(cookie.name, cookie.paths);
    else for (const name of seen) if (cookie.pattern.test(name)) add(name, cookie.paths);
  }
  return [...targets].flatMap(([name, paths]) =>
    [...paths].flatMap((path) => domains.map((domain) => `${name}=; path=${path}; max-age=0${domain ? `; domain=${domain}` : ''}`)),
  );
}
