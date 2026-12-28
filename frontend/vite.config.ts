import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
  },
  test: {
    globals: true,
    environment: 'jsdom',
    setupFiles: ['./tests/setup.ts'],
    // Tests must not depend on a developer's local .env (which may point at a
    // deployed, Cognito-protected stack). Auth tests inject their own config.
    env: { VITE_AUTH_MODE: 'none', VITE_API_BASE_URL: 'http://127.0.0.1:3000' },
  },
});
