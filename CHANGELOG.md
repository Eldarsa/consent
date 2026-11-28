# Changelog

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
