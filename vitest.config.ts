import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

// Unit tests run against synthetic fixtures with Firebase modules mocked:
// they never reach a real project, bucket or account.
export default defineConfig({
  plugins: [react()],
  test: {
    environment: 'jsdom',
    include: ['src/**/*.test.{ts,tsx}'],
    clearMocks: true,
    restoreMocks: true,
  },
});
