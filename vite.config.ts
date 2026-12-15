import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {defineConfig} from 'vite';
import { getBuildEdition } from './editions.js';

export default defineConfig(() => {
  const root = realpathSync.native(fileURLToPath(new URL('.', import.meta.url)));
  const edition = getBuildEdition(process.env.CASHI_EDITION);
  return {
    root,
    // مسارات نسبية مطلوبة لـ Electron
    base: './',
    define: { __CASHI_EDITION__: JSON.stringify(edition) },
    plugins: [react(), tailwindcss()],
    resolve: {
      alias: {
        '@': root,
      },
    },
    build: {
      outDir: edition.id === "zatca" ? "build-zatca/dist" : "dist",
      emptyOutDir: true,
    },
    server: {
      hmr: process.env.DISABLE_HMR !== 'true',
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
