import { defineConfig } from 'vite';
import { viteSingleFile } from 'vite-plugin-singlefile';

const isSingleFile = process.env.SINGLEFILE === '1';

export default defineConfig({
  base: './',
  plugins: isSingleFile ? [viteSingleFile()] : [],
  server: {
    host: true,
    port: 5173,
  },
  build: {
    target: 'es2022',
    minify: 'esbuild',
  },
});
