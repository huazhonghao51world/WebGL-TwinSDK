import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';
import { fileURLToPath } from 'node:url';

export default defineConfig({
  plugins: [vue()],
  server: {
    // TWIN_WEB_HOST=0.0.0.0 opens the page to the LAN (set by `npm run dev -- --lan`)
    host: process.env.TWIN_WEB_HOST || '127.0.0.1',
    port: Number(process.env.TWIN_EDITOR_PORT || 5186),
    strictPort: true,
    fs: {
      allow: ['../', '../../packages', '../../node_modules'].map(directory => fileURLToPath(new URL(directory, import.meta.url))),
      deny: ['**/.data/**', '**/.test-data/**', '**/.env*', '**/*access-keys*', '**/.git/**', '**/platform.sqlite*'],
    },
    proxy: { '/api': `http://127.0.0.1:${process.env.TWIN_API_PORT || 5184}` },
  },
});
