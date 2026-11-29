import { expect, test, type BrowserContext, type Page } from '@playwright/test';
// @ts-expect-error — a plain .mjs helper
import { startServer } from './server.mjs';

// The built package in a real browser against a real server: real cookies
// with real paths and lifetimes, real localStorage, real `storage` events
// between tabs, a record request that really arrives late, and page
// responses that renew the cookie as a site's middleware does.

let site: { origin: string; close(): void };
test.beforeAll(async () => {
  site = await startServer();
});
test.afterAll(() => site.close());
// The server keeps a log per test, told apart by this cookie.
test.beforeEach(async ({ context }, info) => {
  await context.addCookies([{ name: 'test', value: `${info.project.name}-${info.testId}`, url: site.origin }]);
});

const open = async (context: BrowserContext, path = '/') => {
  const page = await context.newPage();
  await page.goto(site.origin + path);
  await page.waitForFunction(() => (window as any).ready === true);
  return page;
};
const cookie = async (context: BrowserContext) => (await context.cookies()).find((c) => c.name === 'site_consent');
/** The stored answer without its moment: "a1m0v1". */
const answerIn = async (context: BrowserContext) => (await cookie(context))?.value.replace(/t\d+$/, '');
const names = async (context: BrowserContext) => (await context.cookies()).filter((c) => c.name !== 'test').map((c) => `${c.name}@${c.path}`).sort();
const serverLog = async (page: Page): Promise<{ records: { analytics: boolean; marketing: boolean; answeredAt: number }[]; seen: (string | null)[] }> =>
  page.evaluate(() => fetch('/log').then((r) => r.json()));
/** The consent commands on the data layer: [command, analytics_storage, ad_storage]. */
const commands = (page: Page) =>
  page.evaluate(() => ((window as any).dataLayer as ArrayLike<any>[]).filter((c) => c[0] === 'consent').map((c) => [c[1], c[2].analytics_storage, c[2].ad_storage]));
const answer = (page: Page, state: { analytics: boolean; marketing: boolean }, delayMs = 0) =>
  page.evaluate(([s, d]) => { (window as any).delayMs = d; (window as any).consent.answer(s, 'banner'); }, [state, delayMs] as const);
const YES = { analytics: true, marketing: true };
const NO = { analytics: false, marketing: false };

test('first visit: everything denied, nothing stored; an answer is applied and stored; the next page restores it before the page script runs, and the server renews the cookie without extending it', async ({ context }) => {
  const page = await open(context);
  expect(await commands(page)).toEqual([['default', 'denied', 'denied']]);
  expect(await cookie(context)).toBeUndefined();
  expect(await page.evaluate(() => (window as any).effective)).toEqual(NO);

  await answer(page, { analytics: true, marketing: false });
  expect(await commands(page)).toEqual([['default', 'denied', 'denied'], ['update', 'granted', 'denied']]);
  const first = (await cookie(context))!;
  expect(first.value).toMatch(/^a1m0v1t\d{13}$/);
  expect(first.expires - Date.now() / 1000).toBeGreaterThan(590);

  await page.waitForTimeout(2100);
  await page.reload();
  await page.waitForFunction(() => (window as any).ready === true);
  expect(await commands(page)).toEqual([['default', 'denied', 'denied'], ['update', 'granted', 'denied']]);
  expect(await page.evaluate(() => (window as any).applied)).toEqual([{ analytics: true, marketing: false, cause: 'start' }]);
  // The page response renewed the cookie: same answer, same moment, same end.
  const renewed = (await cookie(context))!;
  expect(renewed.value).toBe(first.value);
  expect(Math.abs(renewed.expires - first.expires)).toBeLessThan(1.5);
});

test('yes, then a quick no, and the yes reaches the server last: nothing the server does touches the answer, and the record shows the true order', async ({ context }) => {
  const page = await open(context);
  await answer(page, YES, 700);
  await answer(page, NO, 0);
  await page.waitForTimeout(1200);
  expect(await answerIn(context)).toBe('a0m0v1');
  expect((await commands(page)).at(-1)).toEqual(['update', 'denied', 'denied']);
  const { records } = await serverLog(page);
  // Arrived as no, yes; the moments put them back as yes, no.
  expect(records.map((r) => r.marketing)).toEqual([false, true]);
  expect([...records].sort((a, b) => a.answeredAt - b.answeredAt).map((r) => r.marketing)).toEqual([true, false]);
});

test('the visitor leaves at once after a yes and a quick no: the very next request already carries the no, and the page starts from it', async ({ context }) => {
  const page = await open(context);
  await answer(page, YES, 700);
  await answer(page, NO, 0);
  await page.goto('about:blank');
  await page.waitForTimeout(1200); // the late record lands with no page of ours open
  expect(await answerIn(context)).toBe('a0m0v1');

  const next = await open(context);
  // What the SERVER read on that first request: the no. Nothing had to be repaired first.
  const { seen } = await serverLog(next);
  expect(seen.at(-1)).toMatch(/^a0m0v1t/);
  expect(await commands(next)).toEqual([['default', 'denied', 'denied'], ['update', 'denied', 'denied']]);
  expect(await next.evaluate(() => (window as any).effective)).toEqual(NO);
});

test('two tabs: a no in one tab stops the tags and tools in the other at once', async ({ context }) => {
  const a = await open(context);
  const b = await open(context);
  await answer(a, YES);
  await answer(b, NO);
  await expect.poll(() => a.evaluate(() => (window as any).applied.at(-1))).toEqual({ ...NO, cause: 'other-tab' });
  expect((await commands(a)).at(-1)).toEqual(['update', 'denied', 'denied']);
  expect(await answerIn(context)).toBe('a0m0v1');
});

test('a page response that was already on its way when the visitor answered in another tab: the later answer wins on that page, and the cookie is put back for what is left of its life', async ({ context }) => {
  const page = await open(context);
  await answer(page, YES);
  const yes = (await cookie(context))!;
  await page.waitForTimeout(1100);
  await answer(page, NO);
  // The late response re-sets the cookie it was sent: the yes.
  await context.addCookies([{ name: 'site_consent', value: yes.value, url: site.origin, expires: yes.expires }]);

  const next = await open(context);
  expect(await commands(next)).toEqual([['default', 'denied', 'denied'], ['update', 'denied', 'denied']]);
  const repaired = (await cookie(context))!;
  expect(repaired.value).toMatch(/^a0m0v1t/);
  expect(repaired.expires - Date.now() / 1000).toBeLessThanOrEqual(600);
  // From then on the server reads the no as well.
  const after = await open(context);
  expect((await serverLog(after)).seen.at(-1)).toBe(repaired.value);
});

test('an answer past its life is over: it is not applied, not renewed, and nothing in the browser can bring it back', async ({ context }) => {
  const old = `a1m1v1t${Date.now() - 700_000}`; // life is 600 s
  await context.addCookies([{ name: 'site_consent', value: old, url: site.origin }]);
  const page = await open(context);
  await page.evaluate((v) => localStorage.setItem('site_consent', v), old);
  await page.reload();
  await page.waitForFunction(() => (window as any).ready === true);
  expect(await commands(page)).toEqual([['default', 'denied', 'denied']]);
  expect(await page.evaluate(() => (window as any).effective)).toEqual(NO);
  expect(await page.evaluate(() => (window as any).consent.stored())).toBeNull();
  // The server did not renew it: the cookie is still the session cookie the test planted.
  expect((await cookie(context))!.expires).toBe(-1);
  expect(await page.evaluate(() => localStorage.getItem('site_consent'))).toBeNull();
});

test('a no removes the optional cookies already set — including one on another path, from a page that cannot see it — and leaves the rest', async ({ context }) => {
  const app = await open(context, '/app/');
  await app.evaluate(() => {
    document.cookie = '_ga=GA1.1.1; path=/; max-age=600';
    document.cookie = '_fbp=fb.1; path=/; max-age=600';
    document.cookie = 'app_ads=x; path=/app; max-age=600';
    document.cookie = 'session=keep; path=/; max-age=600';
  });
  await answer(app, YES);
  expect(await names(context)).toEqual(['_fbp@/', '_ga@/', 'app_ads@/app', 'session@/', 'site_consent@/']);
  // Reject from "/", where the /app cookie is not in document.cookie at all.
  const home = await open(context, '/');
  expect(await home.evaluate(() => document.cookie.includes('app_ads'))).toBe(false);
  await answer(home, { analytics: true, marketing: false });
  await expect.poll(() => names(context)).toEqual(['_ga@/', 'session@/', 'site_consent@/']);
  await answer(home, NO);
  await expect.poll(() => names(context)).toEqual(['session@/', 'site_consent@/']);
});

test('a record the server refuses is reported to the site, and the answer stands', async ({ context }) => {
  const page = await open(context);
  await page.evaluate(() => { (window as any).failRecord = true; });
  await answer(page, NO);
  await expect.poll(() => page.evaluate(() => (window as any).errors)).toEqual(['record: consent record was refused (500)']);
  expect(await answerIn(context)).toBe('a0m0v1');
});

test('opt-out with Global Privacy Control: marketing is off before any answer, stays off the moment the visitor accepts everything, in every tab, and on the next page', async ({ context }) => {
  await context.addInitScript(() => Object.defineProperty(Navigator.prototype, 'globalPrivacyControl', { get: () => true, configurable: true }));
  const page = await open(context, '/?model=opt-out');
  const other = await open(context, '/?model=opt-out');
  expect(await commands(page)).toEqual([['default', 'granted', 'granted'], ['update', 'granted', 'denied']]);
  expect(await page.evaluate(() => (window as any).effective)).toEqual({ analytics: true, marketing: false });

  await answer(page, YES);
  // At once, on this page — not only after a reload.
  expect((await commands(page)).at(-1)).toEqual(['update', 'granted', 'denied']);
  expect(await page.evaluate(() => (window as any).applied.at(-1))).toEqual({ analytics: true, marketing: false, cause: 'answer' });
  await expect.poll(() => other.evaluate(() => (window as any).applied.at(-1))).toEqual({ analytics: true, marketing: false, cause: 'other-tab' });
  expect((await commands(other)).at(-1)).toEqual(['update', 'granted', 'denied']);
  // The answer itself is kept as given.
  expect(await answerIn(context)).toBe('a1m1v1');

  const again = await open(context, '/?model=opt-out');
  expect(await commands(again)).toEqual([['default', 'granted', 'granted'], ['update', 'granted', 'denied']]);
});

test('site data blocked (touching localStorage throws, as in Chrome): page start, an answer and the next page work on the cookie alone, and nothing is reported', async ({ context }) => {
  await context.addInitScript(() =>
    Object.defineProperty(window, 'localStorage', {
      get() {
        throw new DOMException("Failed to read the 'localStorage' property from 'Window': Access is denied for this document.", 'SecurityError');
      },
      configurable: true,
    }),
  );
  const page = await open(context);
  expect(await commands(page)).toEqual([['default', 'denied', 'denied']]);
  await answer(page, YES);
  expect(await answerIn(context)).toBe('a1m1v1');

  const next = await open(context);
  expect(await commands(next)).toEqual([['default', 'denied', 'denied'], ['update', 'granted', 'granted']]);
  expect(await next.evaluate(() => (window as any).applied)).toEqual([{ analytics: true, marketing: true, cause: 'start' }]);
  expect(await page.evaluate(() => (window as any).errors)).toEqual([]);
  expect(await next.evaluate(() => (window as any).errors)).toEqual([]);
});
