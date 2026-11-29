/// <reference types="vitest/config" />
import { cpSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig, type Plugin } from 'vite';

const root = __dirname;

/** pdf.js needs its character maps and standard fonts as plain files next to the extension. */
function copyPdfjsAssets(): Plugin {
  return {
    name: 'docsy-copy-pdfjs-assets',
    apply: 'build',
    closeBundle() {
      const from = resolve(root, 'node_modules/pdfjs-dist');
      const to = resolve(root, 'dist/pdfjs');
      cpSync(resolve(from, 'cmaps'), resolve(to, 'cmaps'), { recursive: true });
      cpSync(resolve(from, 'standard_fonts'), resolve(to, 'standard_fonts'), { recursive: true });
    },
  };
}

export default defineConfig(({ mode }) => ({
  base: '/',
  publicDir: 'public',
  plugins: [copyPdfjsAssets()],
  worker: { format: 'es' },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    target: 'chrome116',
    sourcemap: mode === 'development',
    minify: mode !== 'development',
    chunkSizeWarningLimit: 2500,
    modulePreload: { polyfill: false },
    rollupOptions: {
      input: {
        home: resolve(root, 'home.html'),
        viewer: resolve(root, 'viewer.html'),
        tools: resolve(root, 'tools.html'),
        popup: resolve(root, 'popup.html'),
        background: resolve(root, 'src/background/sw.ts'),
      },
      output: {
        entryFileNames: (chunk) => (chunk.name === 'background' ? 'background.js' : 'assets/[name]-[hash].js'),
        // Big libraries get their own named chunks, loaded only by the pages that need them.
        manualChunks: (id) => {
          if (id.includes('node_modules/pdfjs-dist/build')) return 'pdfjs';
          if (id.includes('node_modules/xlsx')) return 'xlsx';
          return undefined;
        },
      },
    },
  },
  test: {
    include: ['tests/**/*.test.ts'],
    environment: 'node',
  },
}));
