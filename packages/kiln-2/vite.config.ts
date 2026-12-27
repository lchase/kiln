import path from 'node:path'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

export default defineConfig({
  root: 'ui',
  plugins: [react(), tailwindcss()],
  resolve: { alias: { '@': path.resolve(import.meta.dirname, 'ui') } },
  // The page is only served from your own computer, so one larger file is fine.
  build: { outDir: '../dist/ui', emptyOutDir: true, chunkSizeWarningLimit: 1000 },
})
