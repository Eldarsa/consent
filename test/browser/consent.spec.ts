import { expect, test, type BrowserContext, type Page } from '@playwright/test';
// @ts-expect-error — a plain .mjs helper
import { startServer } from './server.mjs';

// The built package in a real browser against a real server: real cookies
// with real paths and lifetimes, real localStorage, real `storage` events
// between tabs, and server responses that really arrive late.

let site: { origin: string; close(): void };
test.beforeAll(async () => {
  site = await startServer();
});
test.afterAll(() => site.close());

const open = async (context: BrowserContext, path = '/') => {
  const page = await context.newPage();
  await page.goto(site.origin + path);
  await page.waitForFunction(() => (window as any).ready === true);
  return page;
};
const consentCookie = async (context: BrowserContext) => (await context.cookies()).find((c) => c.name === 'site_consent')?.value;
const names = async (context: BrowserContext) => (await context.cookies()).map((c) => `${c.name}@${c.path}`).sort();
/** The consent commands on the data layer: [command, analytics_storage, ad_storage]. */
const commands = (page: Page) =>
  page.evaluate(() => ((window as any).dataLayer as ArrayLike<any>[]).filter((c) => c[0] === 'consent').map((c) => [c[1], c[2].analytics_storage, c[2].ad_storage]));
const answer = (page: Page, state: { analytics: boolean; marketing: boolean }, delayMs = 0) =>
  page.evaluate(([s, d]) => { (window as any).delayMs = d; (window as any).consent.answer(s, 'banner'); }, [state, delayMs] as const);
const YES = { analytics: true, marketing: true };
const NO = { analytics: false, marketing: false };

test('first visit: everything denied, nothing stored; an answer is applied, stored for its lifetime by the server, and restored before the page script runs', async ({ context }) => {
  const page = await open(context);
  expect(await commands(page)).toEqual([['default', 'denied', 'denied']]);
  expect(await consentCookie(context)).toBeUndefined();
  expect(await page.evaluate(() => (window as any).effective)).toEqual(NO);

  const recorded = page.waitForResponse((r) => r.url().endsWith('/record'));
  await answer(page, { analytics: true, marketing: false });
  expect((await recorded).status()).toBe(204);
  expect(await commands(page)).toEqual([['default', 'denied', 'denied'], ['update', 'granted', 'denied']]);
  const cookie = (await context.cookies()).find((c) => c.name === 'site_consent')!;
  expect(cookie.value).toBe('a1m0v1');
  expect(cookie.expires - Date.now() / 1000).toBeGreaterThan(500);

  await page.reload();
  await page.waitForFunction(() => (window as any).ready === true);
  // The inline script restored it; start() then told the site's tools.
  expect(await commands(page)).toEqual([['default', 'denied', 'denied'], ['update', 'granted', 'denied']]);
  expect(await page.evaluate(() => (window as any).applied)).toEqual([{ analytics: true, marketing: false, cause: 'start' }]);
});

test('yes, then a quick no, and the server answers the yes last: the cookie ends as no', async ({ context }) => {
  const page = await open(context);
  await answer(page, YES, 700);
  await answer(page, NO, 0);
  // The late yes lands and is put right as it lands; settle well past it.
  await page.waitForTimeout(1200);
  expect(await consentCookie(context)).toBe('a0m0v1');
  expect((await commands(page)).at(-1)).toEqual(['update', 'denied', 'denied']);
});

test('the visitor left the page before the late yes landed: the next page still starts from the no, and repairs the cookie', async ({ context }) => {
  const page = await open(context);
  await answer(page, YES, 700);
  await answer(page, NO, 0);
  // Leave at once. No script of ours is running when the late response sets its cookie.
  await page.goto('about:blank');
  await expect.poll(() => consentCookie(context), { timeout: 5000 }).toBe('a1m1v1');

  const next = await open(context);
  expect(await commands(next)).toEqual([['default', 'denied', 'denied'], ['update', 'denied', 'denied']]);
  expect(await next.evaluate(() => (window as any).effective)).toEqual(NO);
  expect(await consentCookie(context)).toBe('a0m0v1');
});

test('two tabs: a no in one tab stops the tags and tools in the other at once, and a late yes from the other tab cannot undo it', async ({ context }) => {
  const a = await open(context);
  const b = await open(context);
  await answer(a, YES, 700);
  await answer(b, NO, 0);
  await expect.poll(() => a.evaluate(() => (window as any).applied.at(-1))).toEqual({ ...NO, cause: 'other-tab' });
  expect((await commands(a)).at(-1)).toEqual(['update', 'denied', 'denied']);
  await a.waitForTimeout(1200);
  expect(await consentCookie(context)).toBe('a0m0v1');
});

test('a no removes the optional cookies already set, on every listed path, and leaves the rest', async ({ context }) => {
  const page = await open(context, '/app/');
  await page.evaluate(() => {
    document.cookie = '_ga=GA1.1.1; path=/; max-age=600';
    document.cookie = '_fbp=fb.1; path=/; max-age=600';
    document.cookie = 'app_ads=x; path=/app; max-age=600';
    document.cookie = 'session=keep; path=/; max-age=600';
  });
  await answer(page, YES);
  expect(await names(context)).toEqual(['_fbp@/', '_ga@/', 'app_ads@/app', 'session@/', 'site_consent@/']);
  await answer(page, { analytics: true, marketing: false });
  await expect.poll(() => names(context)).toEqual(['_ga@/', 'session@/', 'site_consent@/']);
  await answer(page, NO);
  await expect.poll(() => names(context)).toEqual(['session@/', 'site_consent@/']);
});

test('a record the server refuses is reported to the site, and the answer stands', async ({ context }) => {
  const page = await open(context);
  await page.evaluate(() => { (window as any).failRecord = true; });
  await answer(page, NO);
  await expect.poll(() => page.evaluate(() => (window as any).errors)).toEqual(['record: consent record was refused (500)']);
  expect(await consentCookie(context)).toBe('a0m0v1');
});

test('opt-out with Global Privacy Control: marketing is off for an unanswered visitor and stays off over a stored yes', async ({ context }) => {
  await context.addInitScript(() => Object.defineProperty(Navigator.prototype, 'globalPrivacyControl', { get: () => true, configurable: true }));
  const page = await open(context, '/?model=opt-out');
  expect(await commands(page)).toEqual([['default', 'granted', 'granted'], ['update', 'granted', 'denied']]);
  expect(await page.evaluate(() => (window as any).effective)).toEqual({ analytics: true, marketing: false });
  await answer(page, YES);
  const again = await open(context, '/?model=opt-out');
  expect(await commands(again)).toEqual([['default', 'granted', 'granted'], ['update', 'granted', 'denied']]);
  expect(await again.evaluate(() => (window as any).effective)).toEqual({ analytics: true, marketing: false });
});
