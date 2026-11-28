import { defineConfig } from '@playwright/test';

// Real-browser tests of the BUILT package (dist), in Chromium and WebKit:
// `pnpm test:browser` builds first.
export default defineConfig({
  testDir: 'test/browser',
  fullyParallel: true,
  reporter: 'list',
  projects: [
    { name: 'chromium', use: { browserName: 'chromium' } },
    { name: 'webkit', use: { browserName: 'webkit' } },
  ],
});
