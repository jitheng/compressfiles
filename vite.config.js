import { resolve } from 'node:path'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// The guide pages in /public are plain HTML, so they can't reference hashed
// bundle names. The guide entry gets a fixed name they can load.
const GUIDE_ENTRY = 'guide'

export default defineConfig({
  plugins: [react()],
  build: {
    rollupOptions: {
      input: {
        main: resolve(__dirname, 'index.html'),
        [GUIDE_ENTRY]: resolve(__dirname, 'src/guide.jsx'),
      },
      output: {
        entryFileNames: (chunk) =>
          chunk.name === GUIDE_ENTRY ? 'assets/guide-tool.js' : 'assets/[name]-[hash].js',
      },
    },
  },
  test: {
    globals: true,
    environment: 'jsdom',
    setupFiles: './src/test/setup.js',
  },
  server: {
    proxy: {
      '/api': {
        target: 'http://localhost:3001',
        changeOrigin: true,
      },
    },
  },
})
