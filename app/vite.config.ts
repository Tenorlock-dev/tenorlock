// The private dashboard build (D7, D27). Output goes to app/dist, which the app Worker serves as static assets
// (wrangler.app.jsonc). The bundle holds no data: everything comes from the authenticated /api/v1 routes.
import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import tailwindcss from '@tailwindcss/vite'

export default defineConfig({
  root: new URL('.', import.meta.url).pathname,
  plugins: [vue(), tailwindcss()],
  build: {
    outDir: 'dist', emptyOutDir: true, sourcemap: false,
    // No injected inline script, so the CSP can stay script-src 'self'.
    modulePreload: {polyfill: false}
  }
})
