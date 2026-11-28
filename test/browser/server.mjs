// A site small enough to read: one page that uses the built package the way
// a real site does (inline script in <head>, controller, a record request),
// and a record route that sets the consent cookie from the server — after a
// delay the test chooses, so responses can be made to arrive out of order.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { consentCookie, consentDefaultScript } from '../../dist/index.js';

const CONFIG_SOURCE = `{
  cookieName: 'site_consent',
  version: 1,
  maxAgeSeconds: 600,
  optionalCookies: {
    analytics: [{ pattern: /^_ga(?:_.+)?$/, setBy: 'Google Analytics' }],
    marketing: [{ pattern: /^_fbp$/, setBy: 'Meta' }, { pattern: /^app_ads$/, setBy: 'An ad tag', paths: ['/', '/app'] }],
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
  // delayMs travels with the answer so a test can make this response late.
  record: (state, source) => fetch('/record', { method: 'POST', keepalive: true, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...state, source, delayMs: window.delayMs || 0, fail: window.failRecord || false }) }),
});
window.effective = window.consent.start(${JSON.stringify(model)});
window.ready = true;
</script></head><body><a href="/">home</a> <a href="/app/">app</a></body></html>`;

export function startServer() {
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    if (req.method === 'POST' && url.pathname === '/record') {
      let raw = '';
      for await (const chunk of req) raw += chunk;
      const body = JSON.parse(raw);
      setTimeout(() => {
        if (body.fail) return res.writeHead(500).end();
        const c = consentCookie(body, CONFIG, { secure: false });
        res.writeHead(204, { 'set-cookie': `${c.name}=${c.value}; Path=/; Max-Age=${c.options.maxAge}; SameSite=Lax` }).end();
      }, body.delayMs);
      return;
    }
    if (url.pathname.startsWith('/dist/')) {
      const file = await readFile(new URL(`../..${url.pathname}`, import.meta.url)).catch(() => null);
      if (!file) return res.writeHead(404).end();
      return res.writeHead(200, { 'content-type': 'text/javascript' }).end(file);
    }
    if (url.pathname === '/' || url.pathname === '/app/') {
      return res.writeHead(200, { 'content-type': 'text/html' }).end(page(url.searchParams.get('model') === 'opt-out' ? 'opt-out' : 'opt-in'));
    }
    res.writeHead(404).end();
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ origin: `http://127.0.0.1:${server.address().port}`, close: () => server.close() })));
}
