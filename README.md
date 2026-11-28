# @venturetime/consent

Cookie consent without a banner vendor. The rules that are the same on every
site live here; each site brings its own look, wording and storage.

It has no markup, no text, no database and no framework in its core. React is
needed only for `@venturetime/consent/react`.

```sh
pnpm add @venturetime/consent
```

## Why not a vendor banner

A vendor banner keeps its own copy of the visitor's answer in its own cookie,
next to whatever the site keeps. Two copies can disagree: a tag that never
restores the answer on a returning visit, a cookie sweep that deletes the
site's own cookies. A vendor banner is also licensed per domain, so every new
market needs setup in someone else's dashboard before it can ask anyone
anything. Here there is one answer, in one first-party cookie, written by the
code that reads it.

## What is in here

| Module | What it does |
| --- | --- |
| `state` | The answer `{ analytics, marketing }`, its cookie value (`a1m0v1`), the version rule, Google Consent Mode v2 signals, what applies to a visitor who has not answered (`opt-in` / `opt-out`, Global Privacy Control), the cookie as a server sets it |
| `inline-script` | The `<head>` script: Consent Mode default, then the stored answer, before the tag manager loads |
| `controller` | `createConsent(config, hooks)`: the one place an answer is applied — Consent Mode update → the site's hooks → cookies of a refused purpose removed → cookie written → subscribers |
| `cookies` | Which cookies to expire for a refused purpose, on the host and its parent domains |
| `react` | `useConsentBanner(consent, model)`: when the banner shows, what the switches start as, focus and Escape. No markup |

## Use

```ts
// consent.ts — the site's config and controller
import { createConsent, type ConsentConfig } from '@venturetime/consent';

export const CONSENT: ConsentConfig = {
  cookieName: 'site_consent',
  version: 1, // raise it when what you ask changes: everyone is asked again
  maxAgeSeconds: 60 * 60 * 24 * 180,
  optionalCookies: {
    analytics: [{ pattern: /^_ga(?:_.+)?$/, setBy: 'Google Analytics' }],
    marketing: [{ pattern: /^_fbp$/, setBy: 'Meta' }],
  },
};

export const consent = createConsent(CONSENT, {
  record: (state, source) =>
    fetch('/api/consent', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...state, source }),
      keepalive: true,
    }),
});
```

```tsx
// In <head>, before the tag manager's loader
import { consentDefaultScript } from '@venturetime/consent';

<script dangerouslySetInnerHTML={{ __html: consentDefaultScript(CONSENT, 'opt-in') }} />;
```

```tsx
// The banner: your markup, this hook's behaviour
'use client';
import { useConsentBanner } from '@venturetime/consent/react';

consent.ensureDefault();

export function Banner() {
  const b = useConsentBanner(consent, 'opt-in');
  if (b.view === 'hidden') return null;
  return (
    <section ref={b.cardRef} role="dialog" aria-modal="false" tabIndex={-1}>
      {/* b.view === 'choose': one switch per purpose from b.choice / b.setChoice, and b.save */}
      <button onClick={b.rejectAll}>Reject all</button>
      <button onClick={b.acceptAll}>Accept all</button>
      {b.view === 'ask' && <button onClick={b.choose}>Let me choose</button>}
    </section>
  );
}
```

```ts
// POST /api/consent — the record, and the cookie from the server
import { consentCookie } from '@venturetime/consent';

const cookie = consentCookie(state, CONSENT, { secure: true });
// store one row per answer, then set cookie.name / cookie.value / cookie.options on the response
```

## What a site brings

1. **Config** (`ConsentConfig`): the cookie's name, the version of what is
   asked, how long an answer stands, and the optional cookies its tags set.
2. **The model**: `opt-in` (nothing optional before a yes; the banner asks on
   the first visit) or `opt-out` (no banner on arrival; a browser sending
   Global Privacy Control has refused marketing), per site or per market.
3. **The banner's markup**, in the site's own design, driven by
   `useConsentBanner`. Two rules the markup must keep: "reject all" and
   "accept all" are the same control side by side, and the page behind the
   banner is never blocked.
4. **The wording**, per language, including the name of each recipient.
5. **A "Cookie settings" link** on every page that calls
   `consent.openSettings()`.
6. **A server route** that the `record` hook posts to. It stores one row per
   answer (who, market, language, choices, version, time) and sets the cookie
   again with `consentCookie(...)`: Safari cuts a cookie written by a script
   to seven days, one set by a response keeps its full life. The route must
   refuse a request from another origin — its response sets the cookie that
   says what the visitor agreed to.
7. **Hooks** for anything else that follows the answer (`onApply`: product
   analytics opt-in and opt-out).

## Moving a site onto it

1. List every tag the site runs and every cookie those tags set. Put the
   cookies in `optionalCookies` under their purpose.
2. Make sure each tag in the tag manager waits for its Consent Mode signal
   (`analytics_storage`, `ad_storage`). A tag that fires without one is not
   stopped by any banner.
3. Add the config, the controller, the inline script in `<head>` before the
   tag manager, the banner, the settings link, the route and the table.
4. If the site had a vendor banner whose answers should carry over, read the
   vendor's cookie once in an inline script before `consentDefaultScript`,
   write this cookie, and remove the vendor's. Otherwise visitors are asked
   again.
5. Check in a browser with third-party requests blocked: default denied and
   no optional cookie before an answer; update after; restored on reload
   before the tag manager loads; a refusal removes the cookies.
6. On the day it goes live: remove the vendor's tag from the tag manager,
   export the vendor's consent log, update the privacy policy so it lists the
   cookies itself, cancel the vendor.

## Changing this package

- Nothing that only one site needs goes in here: no markup, no text, no
  cookie names, no database.
- The cookie format and the order inside `apply` are a contract with every
  site's stored answers and tags. Changing either is a breaking change and a
  new major version.
- The inline script has its own copy of the cookie parser. The tests check it
  against `readConsent`; keep them in step.

## Releasing

Set the version in `package.json`, merge, then publish a GitHub release whose
tag is that version with a `v` in front (`v0.2.0`). The release workflow runs
the checks and publishes to npm. Nothing is published any other way.

This is not legal advice: the package keeps the mechanics right, and the
wording, the purposes and the choice of model are each site's to decide.
