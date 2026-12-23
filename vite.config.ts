import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { serviceWorker } from './service-worker/plugin'

// https://vitejs.dev/config/
export default defineConfig({
  plugins: [react(), serviceWorker()],
  build: {
    target: 'esnext',
    minify: 'esbuild',
    sourcemap: false,
    chunkSizeWarningLimit: 1000,
  },
  publicDir: 'public',
})

