import fs from 'fs';
import path from 'path';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

function resolveAppVersion(): string {
  try {
    const v = fs.readFileSync(path.resolve(__dirname, '../VERSION'), 'utf8').trim().replace(/^v/i, '');
    if (v) return v;
  } catch {}
  try {
    const pkg = JSON.parse(fs.readFileSync(path.resolve(__dirname, './package.json'), 'utf8'));
    if (pkg?.version) return String(pkg.version);
  } catch {}
  return '2.1.0';
}

export default defineConfig({
  base: './',
  plugins: [react()],
  define: {
    __MASTERBRAIN_VERSION__: JSON.stringify(resolveAppVersion()),
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    sourcemap: false,
    target: 'es2022',
    chunkSizeWarningLimit: 4000,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('preload-helper') || id.includes('commonjsHelpers')) {
            return 'vendor-react';
          }
          if (id.includes('node_modules/monaco-editor')) {
            return 'vendor-monaco';
          }
          if (id.includes('node_modules/@xterm')) {
            return 'vendor-xterm';
          }
          if (id.includes('node_modules/react') || id.includes('node_modules/scheduler')) {
            return 'vendor-react';
          }
          if (id.includes('node_modules/lucide-react')) {
            return 'vendor-icons';
          }
        },
      },
    },
  },
  server: {
    port: 5173,
    strictPort: true,
  },
});
