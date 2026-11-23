export default {
  server: {
    port: 5187, strictPort: true,
    proxy: { '/api': 'http://127.0.0.1:5184' },
    fs: { deny: ['**/.data/**', '**/.test-data/**', '**/.env*', '**/*access-keys*', '**/platform.sqlite*'] },
  },
};
