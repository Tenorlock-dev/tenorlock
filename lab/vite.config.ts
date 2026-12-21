// The holder lab page (public, free). Output goes to lab/dist, which the tenorlock-holder-lab Worker serves as
// static assets (wrangler.lab.jsonc). The gated modules are built separately by lab/build.mjs into
// lab/dist/premium/ and are never part of this bundle: the page loads them by URL only after a pass exists.
import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'

export default defineConfig({
  root: new URL('.', import.meta.url).pathname,
  plugins: [vue()],
  build: {
    outDir: 'dist', emptyOutDir: true, sourcemap: false,
    // No injected inline script and no data: URLs, so the CSP can stay script-src 'self' and img-src 'self'.
    modulePreload: {polyfill: false},
    assetsInlineLimit: 0
  }
})
