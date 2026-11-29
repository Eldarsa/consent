# Changelog

## 0.3.2

- **No report for a browser without `localStorage`.** A visitor whose
  browser blocks site data makes every touch of `localStorage` throw
  `SecurityError`. The controller reported that as a `'storage'` error on
  every page load (from `start()` → `reconcile()`) and on every answer, yet
  nothing was wrong: the memory is only an extra copy for other tabs, and
  the cookie carries the answer. Such a browser is now simply a browser
  without the memory, as `getStoredConsent` already treated it. Seen live on
  one site, 2026-11-29.
- **A report when the answer was really not kept.** After writing the
  consent cookie the controller reads it back. A browser that blocks cookies
  drops the write without an error, and a second cookie of the same name on
  another path or domain can shadow it; either way the next page would not
  have the answer. That now goes to `onError` with step `'storage'`, once
  per answer, never on page load.
- Nothing to change in a site.

## 0.3.1

- **One Consent Mode default per page.** The head script no longer pushes a
  second `default` when the data layer already holds one. On a site whose
  framework loads the head script late (a `<Script src>` in Next's App
  Router), the controller's `ensureDefault` could run first; the head script
  then pushed a second default after the stored answer's update, putting the
  tags back to the default until the update came again. The stored answer is
  still applied either way. Seen live on one site, 2026-11-28. Nothing to
  change in a site.

## 0.3.0

A second outside review. The persistence protocol changes: **the browser
owns the answer, and the server only renews what the browser sent it.**

Breaking, for every site:

- **The record route must stop setting the consent cookie.** `consentCookie`
  is removed. A response to a request that carries an answer can land after
  a later answer and put the older one back.
- **Renew the cookie in the middleware instead**, on page requests:
  `renewedConsentCookie(the cookie the request carried, config, { secure })`.
- The stored value now carries the moment of the answer: `a1m0v1t<ms>`.
  Values without it still count; the server gives them one at the next
  renewal. `readConsent` ends an answer when its life is over (pass
  `maxAgeSeconds`, i.e. the whole config).
- `record(state, source, answeredAt)`: store the moment; requests can arrive
  out of order.
- Sites with a static copy of the inline script must regenerate it.

Fixed:

- **Global Privacy Control was bypassed at the moment of an answer**, from
  another tab, and in the fallback default: only the next page load applied
  it. Tags, `onApply` and subscribers now always get what applies; the
  answer is stored and recorded as given. `consent.setModel(model)`
  (`start` and `useConsentBanner` call it).
- **An out-of-date cookie could reach the server** before the browser
  repaired it. With renewal from the page request's own cookie, the first
  request after any sequence of answers carries the last one.
- **The repair could revive or extend an answer.** Both copies carry the
  moment; the later one wins; a repair gives the cookie what is left of the
  answer's life; an answer past its life counts for nothing.
- **A cookie on another path was never found** from a page that could not
  see it. List it by exact `name` and it is removed from any page.
- **A browser refusing a cookie write could stop a decision.** Cookie and
  storage writes are guarded and reported as `'storage'`.
- `consent.dispose()`.

## 0.2.0

Hardening after an outside review. Sites should call `consent.start(model)`
at page start (it replaces `ensureDefault()`, which still works) and wire
`onError`.

- **An older answer cannot come back.** A late server response used to be
  able to put an earlier "yes" back over a "no". The latest answer is now
  also kept in `localStorage`, and corrects the cookie as the response lands
  or on the next page load, before any tag runs. `consent.reconcile()` is
  public for sites that record outside the `record` hook.
- **A failing hook no longer stops a decision.** `onApply`, subscribers and
  `record` are isolated; failures go to the new `onError(error, step)`.
- **`consent.start(model)`** runs `onApply` with what applies at page start,
  answered or not. `onApply` now gets a second argument: `'answer'`,
  `'start'` or `'other-tab'`.
- **Answers from other tabs** are applied at once; `useConsentBanner` closes
  the question when an answer is given elsewhere.
- **Global Privacy Control wins over a stored yes** in an `opt-out` model.
  New config field `globalPrivacyControl: 'signal-wins' | 'answer-wins'`.
  New `effectiveConsent()` and `consent.effective(model)`.
- **A record that is refused is reported:** a rejected promise, a thrown
  hook or a response with `ok: false`.
- **Config is validated** at every entry point (`assertConsentConfig`):
  cookie name, version, lifetime, cookie patterns (no `g` or `y` flag),
  paths.
- **Cookie cleanup takes paths:** `paths` on an optional cookie.
- `consentDefaultScript` now needs `maxAgeSeconds` in its config (pass the
  whole config).
- Real-browser tests (Chromium, WebKit) of the built package.

## 0.1.0

First release.
