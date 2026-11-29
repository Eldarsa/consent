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
| `state` | The answer `{ analytics, marketing }`, its stored value (`a1m0v1t…`: purposes, version, the moment it was given), the version rule, Google Consent Mode v2 signals, `effectiveConsent` (what applies to a visitor now: the answer, else the model's rule, with Global Privacy Control), `renewedConsentCookie` (how a server renews the cookie), `assertConsentConfig` |
| `inline-script` | The `<head>` script: Consent Mode default, then the stored answer, before the tag manager loads |
| `controller` | `createConsent(config, hooks)`: the one place an answer is applied — Consent Mode update → the site's hooks → cookies of a refused purpose removed → cookie and memory written → subscribers. `start(model)` at page start; answers from other tabs; a failing hook never stops a decision |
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
  // Other tools that follow consent. Runs on every decision and at page start.
  onApply: (state) => (state.analytics ? analytics.optIn() : analytics.optOut()),
  // Return the fetch promise: a network failure or a response that is not ok goes to onError.
  record: (state, source, answeredAt) =>
    fetch('/api/consent', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...state, source, answeredAt }),
      keepalive: true,
    }),
  // A hook threw, the record was not taken, or the browser did not keep the answer. The answer was applied all the same.
  onError: (error, step) => reportError(error, { step }),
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

// Once, before optional SDKs initialise: a Consent Mode default exists, an
// out-of-date cookie is put right, and onApply runs
// with what applies to this visitor — answered or not.
consent.start('opt-in');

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
// Middleware, on page requests: the server renews the cookie the request carried.
import { renewedConsentCookie } from '@venturetime/consent';

const renewed = renewedConsentCookie(request.cookies.get(CONSENT.cookieName)?.value, CONSENT, { secure: true });
if (renewed) response.cookies.set(renewed.name, renewed.value, renewed.options);
```

```ts
// POST /api/consent — the record, and nothing else
// Store one row per answer, with the moment it was given. Do NOT set the consent cookie here.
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
   answer (who, market, language, choices, version, and the moment the
   answer was given — requests can arrive out of order, the moment puts them
   back). It must **not** set the consent cookie.
7. **Cookie renewal in the middleware**, on page requests:
   `renewedConsentCookie(the cookie the request carried, CONFIG, …)`. Safari
   cuts a cookie written by a script to seven days; one set by a response
   keeps its life. Renewal never extends an answer: its life is counted from
   the moment it was given.
8. **Hooks** for anything else that follows the answer (`onApply`: product
   analytics opt-in and opt-out), and `onError` wired to the site's
   monitoring.
9. **One call at page start**, `consent.start(model)`, before optional SDKs
   initialise. On the server, read the cookie with
   `effectiveConsent(readConsent(cookie, CONFIG), model, request has Sec-GPC: 1, CONFIG)`.

## Moving a site onto it

1. List every tag the site runs and every cookie those tags set. Put the
   cookies in `optionalCookies` under their purpose.
2. Make sure each tag in the tag manager waits for its Consent Mode signal
   (`analytics_storage`, `ad_storage`). A tag that fires without one is not
   stopped by any banner.
3. Add the config, the controller, the inline script in `<head>` before the
   tag manager, the banner, the settings link, the record route and its
   table, and the cookie renewal in the middleware.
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

## What it guarantees, and what it does not

**The browser owns the answer; the server only renews what the browser sent
it.** The moment a visitor answers, the page writes the cookie. No request
that carries an answer to the server gets to set the cookie from it, because
its response could land after a later answer — with no page open to notice —
and put the older one back. The server sets the cookie in one place only: on
the response to a page request, with the value that request itself carried.
So the first request after any sequence of answers already carries the last
one.

**Two copies, and the later one is the answer.** One case is left where a
response can land out of date: a page request already on its way from one
tab while the visitor answers in another. Every answer is therefore also
kept in `localStorage` under the cookie's name, and both copies carry the
moment of the answer. When they differ, the later one is read — by the
inline script, before any tag runs — and the cookie is rewritten with it.
The memory only corrects a cookie that exists.

**An answer ends on time.** Its life is counted from the moment it was
given. Renewing or repairing the cookie gives it what is left, never a fresh
term, and an answer past its life counts for nothing in either copy.

**Nothing a site or a browser throws can stop a decision.** If `onApply`, a
subscriber or `record` throws, or the browser refuses the cookie, every
other step still runs: the tags are told, the tools are told, the record is
sent. The failure goes to `onError`; step `'storage'` means the answer is in
force on this page but the next page will not have it: the cookie was
refused, or reading it back does not give the answer just written (a browser
that blocks cookies drops the write without an error; a second cookie of the
same name on another path or domain can shadow it). A browser that offers no
`localStorage` — site data blocked, some in-app browsers — is not an error
and is never reported: the cookie alone carries the answer.

**Tabs agree.** An answer in one tab reaches the tags, `onApply` and the
banner in every other tab of the site at once. It travels by the memory's
`storage` event, so in a browser that refuses `localStorage` each tab catches
up on its next page load.

**Global Privacy Control**, in an `opt-out` model: marketing is off for as
long as the browser sends the signal, also over a stored yes, on every path —
the inline script, page start, the moment of an answer, an answer from
another tab. What the visitor said is stored and recorded as given; what the
tags, `onApply` and subscribers get is what applies
(`globalPrivacyControl: 'answer-wins'` in the config turns the signal's
precedence off; decide it per market with whoever owns its privacy policy).
In an `opt-in` model the signal changes nothing: nothing runs without a yes,
and a yes was asked for.

**What an answer is valid for:** this browser, this host, this cookie name,
until the cookie's lifetime ends or `version` is raised. It carries no market
and no model: a site that serves markets with different rules from one host
should give each its own `cookieName`. An answer to a higher version than the
site now runs still counts (a rollback), which assumes a version only adds to
what was asked.

What it does **not** guarantee:

- **That a tag has stopped by the time the cleanup runs.** The Consent Mode
  update is a command on the data layer; a tag manager normally acts on it at
  once, but a tag in mid-flight can still write a cookie afterwards. The
  stored answer is the durable part: from the next page load every tag starts
  denied. Check what you rely on against your own container, with nothing
  blocked.
- **That every trace of a refused purpose is gone.** Cleanup removes cookies
  on the host and its parent domains, on the paths you list (`/` by
  default). A cookie listed by `pattern` has to be seen to be removed, and a
  page only sees cookies whose path covers its own address: list a cookie on
  another path by its exact `name` and it is removed from any page. It cannot
  reach cookies marked `HttpOnly` (a cookie a server set without that mark is
  an ordinary cookie), cookies of another site in an iframe, or what a tag
  keeps in `localStorage` or IndexedDB. Those are the site's to clean up
  where they exist.
- **That the server never reads an out-of-date answer.** In the two-tab case
  above, the one page request that follows carries the older cookie; the
  page corrects it as it loads. A server that acts on consent while
  rendering that page acts on the older answer. Read consent on the server
  at the point of use (a checkout request), not on the page request.
- **That a tag waits for consent at all.** A tag that does not check its
  Consent Mode signal is not stopped by any banner.
- **That the record was written.** The answer never waits for the server.
  Wire `onError` to your monitoring, or a failing route goes unseen.

## Tests

`pnpm test` runs the unit tests. `pnpm test:browser` builds the package and
runs it in Chromium and WebKit against a small test server
(`test/browser`): real cookies with real paths and lifetimes, a record that
really arrives late, leaving the page before it lands, what the server reads
on the next request, renewal that does not extend an answer, an answer past
its life, two tabs, Global Privacy Control. They do not run a real tag container; that
check belongs in each site.

## Changing this package

- Nothing that only one site needs goes in here: no markup, no text, no
  cookie names, no database.
- The stored value's format and the order inside a decision are a contract
  with every site's stored answers and tags. Changing either is a breaking change and a
  new major version.
- The inline script has its own copy of the cookie parser. The tests check it
  against `readConsent`; keep them in step.

## Releasing

Set the version in `package.json`, merge, then publish a GitHub release whose
tag is that version with a `v` in front (`v0.2.0`). The release workflow runs
the checks and publishes to npm. Nothing is published any other way.

This is not legal advice: the package keeps the mechanics right, and the
wording, the purposes and the choice of model are each site's to decide.
