import { defineConfig } from 'vitest/config';

// Unit tests only; test/browser is Playwright's (pnpm test:browser).
export default defineConfig({ test: { include: ['test/*.test.{ts,tsx}'] } });
