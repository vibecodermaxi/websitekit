import { defineConfig } from 'tsup';

/**
 * A library and a command. The library ships types; the command is `dist/cli.js` with its shebang
 * kept, which `bin` points at. `viem` and the SDK stay outside the build: one copy of each, so a
 * caller's `PublicClient` is the SDK's.
 */
export default defineConfig({
  entry: ['src/index.ts', 'src/cli.ts'],
  format: ['esm'],
  dts: { entry: 'src/index.ts' },
  sourcemap: true,
  clean: true,
  target: 'node20',
  external: ['viem', '@websitekit/sdk'],
});
