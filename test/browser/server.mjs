// A site small enough to read: one page that uses the built package the way
// a real site does (inline script in <head>, controller, a record request),
// a record route that keeps what it is sent — after a delay the test
// chooses, so requests can be made to arrive out of order — and page
// responses that renew the consent cookie from the cookie the request
// carried, as a site's middleware does.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { consentDefaultScript, renewedConsentCookie } from '../../dist/index.js';

const CONFIG_SOURCE = `{
  cookieName: 'site_consent',
  version: 1,
  maxAgeSeconds: 600,
  optionalCookies: {
    analytics: [{ pattern: /^_ga(?:_.+)?$/, setBy: 'Google Analytics' }],
    marketing: [{ pattern: /^_fbp$/, setBy: 'Meta' }, { name: 'app_ads', setBy: 'An ad tag', paths: ['/app'] }],
  },
}`;
const CONFIG = new Function(`return ${CONFIG_SOURCE}`)();

const page = (model) => `<!doctype html><html><head><meta charset="utf-8"><title>consent test site</title>
<script>${consentDefaultScript(CONFIG, model)}</script>
<script type="module">
import { createConsent } from '/dist/index.js';
window.applied = [];
window.errors = [];
window.consent = createConsent(${CONFIG_SOURCE}, {
  onApply: (state, cause) => window.applied.push({ ...state, cause }),
  onError: (error, step) => window.errors.push(step + ': ' + error.message),
  // delayMs travels with the answer so a test can make this request late.
  record: (state, source, answeredAt) => fetch('/record', { method: 'POST', keepalive: true, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...state, source, answeredAt, delayMs: window.delayMs || 0, fail: window.failRecord || false }) }),
});
window.effective = window.consent.start(${JSON.stringify(model)});
window.ready = true;
</script></head><body><a href="/">home</a> <a href="/app/">app</a></body></html>`;

export function startServer() {
  /** Per test (the `test` cookie the spec sets): the records received, in the order they arrived, and the consent cookie each page request carried. */
  const logs = new Map();
  const log = (req) => {
    const id = /(?:^|; )test=([^;]+)/.exec(req.headers.cookie ?? '')?.[1] ?? 'none';
    if (!logs.has(id)) logs.set(id, { records: [], seen: [] });
    return logs.get(id);
  };
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    if (req.method === 'POST' && url.pathname === '/record') {
      let raw = '';
      for await (const chunk of req) raw += chunk;
      const body = JSON.parse(raw);
      setTimeout(() => {
        if (body.fail) return res.writeHead(500).end();
        log(req).records.push({ analytics: body.analytics, marketing: body.marketing, answeredAt: body.answeredAt });
        // No Set-Cookie: the record is a record. The browser owns the answer.
        res.writeHead(204).end();
      }, body.delayMs);
      return;
    }
    if (url.pathname === '/log') return res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(log(req)));
    if (url.pathname.startsWith('/dist/')) {
      const file = await readFile(new URL(`../..${url.pathname}`, import.meta.url)).catch(() => null);
      if (!file) return res.writeHead(404).end();
      return res.writeHead(200, { 'content-type': 'text/javascript' }).end(file);
    }
    if (url.pathname === '/' || url.pathname === '/app/') {
      const carried = /(?:^|; )site_consent=([^;]*)/.exec(req.headers.cookie ?? '')?.[1];
      log(req).seen.push(carried ?? null);
      const renewed = renewedConsentCookie(carried, CONFIG, { secure: false });
      const headers = { 'content-type': 'text/html' };
      if (renewed) headers['set-cookie'] = `${renewed.name}=${renewed.value}; Path=/; Max-Age=${renewed.options.maxAge}; SameSite=Lax`;
      return res.writeHead(200, headers).end(page(url.searchParams.get('model') === 'opt-out' ? 'opt-out' : 'opt-in'));
    }
    res.writeHead(404).end();
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ origin: `http://127.0.0.1:${server.address().port}`, close: () => server.close() })));
}
