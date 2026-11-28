// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createConsent, type ConsentConfig, type ConsentModel } from '../src';
import { useConsentBanner } from '../src/react';

const config: ConsentConfig = { cookieName: 'site_consent', version: 2, maxAgeSeconds: 1000, optionalCookies: { analytics: [], marketing: [] } };
const record = vi.fn();
const consent = createConsent(config, { record });

// The smallest banner that follows the hook: what a site's own markup does.
function Banner({ model }: { model: ConsentModel }) {
  const b = useConsentBanner(consent, model);
  if (b.view === 'hidden') return null;
  return (
    <div ref={b.cardRef} role="dialog" tabIndex={-1} data-view={b.view}>
      <button onClick={b.rejectAll}>reject</button>
      <button onClick={b.acceptAll}>accept</button>
      {b.view === 'ask' && <button onClick={b.choose}>choose</button>}
      {b.view === 'choose' && (
        <>
          <input type="checkbox" aria-label="analytics" checked={b.choice.analytics} onChange={(e) => b.setChoice((c) => ({ ...c, analytics: e.target.checked }))} />
          <input type="checkbox" aria-label="marketing" checked={b.choice.marketing} onChange={(e) => b.setChoice((c) => ({ ...c, marketing: e.target.checked }))} />
          <button onClick={b.save}>save</button>
          <button onClick={b.close}>close</button>
        </>
      )}
    </div>
  );
}

const setCookie = (value: string | null) => {
  document.cookie = value === null ? 'site_consent=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/' : `site_consent=${value}; path=/`;
};
let root: Root | null = null;
let host: HTMLDivElement;
beforeEach(() => {
  (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  localStorage.clear();
  host = document.createElement('div');
  document.body.appendChild(host);
  record.mockReset();
  consent.setModel('opt-in');
  setCookie(null);
});
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  host.remove();
});

function mount(model: ConsentModel = 'opt-in') {
  root = createRoot(host);
  act(() => root!.render(<Banner model={model} />));
}
const dialog = () => host.querySelector<HTMLElement>('[role="dialog"]');
const click = (label: string) => act(() => [...host.querySelectorAll('button')].find((b) => b.textContent === label)!.click());
const boxes = () => [...host.querySelectorAll<HTMLInputElement>('input')].map((i) => i.checked);

test('opt-in: asks on the first visit; an answer is applied, recorded as given on the banner, and the banner goes', () => {
  mount();
  expect(dialog()!.dataset.view).toBe('ask');
  expect(record).not.toHaveBeenCalled();
  click('accept');
  expect(dialog()).toBeNull();
  expect(consent.stored()).toEqual({ analytics: true, marketing: true });
  expect(record).toHaveBeenCalledWith({ analytics: true, marketing: true }, 'banner', expect.any(Number));
});

test('nothing is pre-ticked: choosing starts with every switch off, and only what is switched on is saved', () => {
  mount();
  click('choose');
  expect(boxes()).toEqual([false, false]);
  act(() => host.querySelector<HTMLInputElement>('input[aria-label="analytics"]')!.click());
  click('save');
  expect(consent.stored()).toEqual({ analytics: true, marketing: false });
  expect(record).toHaveBeenCalledWith({ analytics: true, marketing: false }, 'banner', expect.any(Number));
});

test('closing the choices without answering leaves the question open', () => {
  mount();
  click('choose');
  click('close');
  expect(dialog()!.dataset.view).toBe('ask');
  expect(record).not.toHaveBeenCalled();
});

test('no banner for an answer that still counts; an answer to an older version is asked again', () => {
  setCookie('a1m0v2');
  mount();
  expect(dialog()).toBeNull();
  act(() => root!.unmount());
  setCookie('a1m1v1');
  mount();
  expect(dialog()!.dataset.view).toBe('ask');
});

test('"Cookie settings": shows the stored answer, takes focus, records a change as given in settings, hands focus back', () => {
  setCookie('a1m1v2');
  mount();
  const link = document.createElement('button');
  document.body.appendChild(link);
  link.focus();
  act(() => consent.openSettings());
  expect(dialog()!.dataset.view).toBe('choose');
  expect(boxes()).toEqual([true, true]);
  expect(document.activeElement).toBe(dialog());
  click('reject');
  expect(record).toHaveBeenCalledWith({ analytics: false, marketing: false }, 'settings', expect.any(Number));
  expect(dialog()).toBeNull();
  expect(document.activeElement).toBe(link);

  // Escape closes it without answering.
  act(() => consent.openSettings());
  act(() => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); });
  expect(dialog()).toBeNull();
  expect(record).toHaveBeenCalledTimes(1);
  link.remove();
});

test('opt-out: no banner on arrival; "Cookie settings" shows what applies to a visitor who has not answered', () => {
  mount('opt-out');
  expect(dialog()).toBeNull();
  act(() => consent.openSettings());
  expect(boxes()).toEqual([true, true]);
  click('close');
  expect(dialog()).toBeNull();
});

test('an answer given elsewhere — another banner, another tab — closes the question here and is what the switches then show', () => {
  mount();
  expect(dialog()!.dataset.view).toBe('ask');
  act(() => consent.apply({ analytics: false, marketing: true }));
  expect(dialog()).toBeNull();
  expect(record).not.toHaveBeenCalled();
  act(() => consent.openSettings());
  expect(boxes()).toEqual([false, true]);
  // With the choices open, a decision elsewhere updates the switches and leaves the panel open.
  act(() => consent.apply({ analytics: true, marketing: false }));
  expect(dialog()!.dataset.view).toBe('choose');
  expect(boxes()).toEqual([true, false]);
});

test('opt-out with Global Privacy Control: the switches show marketing off, also over a stored yes', () => {
  Object.defineProperty(navigator, 'globalPrivacyControl', { value: true, configurable: true });
  try {
    mount('opt-out');
    act(() => consent.openSettings());
    expect(boxes()).toEqual([true, false]);
    click('close');
    setCookie('a1m1v2');
    act(() => consent.openSettings());
    expect(boxes()).toEqual([true, false]);
    // …and saying yes to everything with the signal on still leaves marketing off, at once.
    const applied: unknown[] = [];
    const stop = consent.subscribe((state) => applied.push(state));
    click('accept');
    stop();
    expect(applied).toEqual([{ analytics: true, marketing: false }]);
    expect(record).toHaveBeenLastCalledWith({ analytics: true, marketing: true }, 'settings', expect.any(Number));
  } finally {
    delete (navigator as { globalPrivacyControl?: boolean }).globalPrivacyControl;
  }
});
