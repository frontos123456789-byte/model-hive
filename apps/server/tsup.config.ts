import { defineConfig } from 'tsup';

export default defineConfig({
  entry: ['src/index.ts'],
  format: ['esm'],
  target: 'node22',
  outDir: 'dist',
  sourcemap: true,
  clean: true,
  // WASM and the HTML parser stay in node_modules. Bundling them breaks their file layout.
  external: ['quickjs-emscripten', 'cheerio'],
});
