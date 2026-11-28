import { defineConfig } from 'tsup';

// Two entry points, built apart, so the core never pulls in React and the
// React entry stays one client module (its "use client" line is kept).
export default defineConfig([
  { entry: { index: 'src/index.ts' }, format: 'esm', dts: true, clean: true, target: 'es2022' },
  { entry: { react: 'src/react.ts' }, format: 'esm', dts: true, target: 'es2022', external: ['react'] },
]);
