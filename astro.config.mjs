// TENORLOCK public website. Owner decision D3: Astro, static output only, no adapter, no SSR.
// The Worker in src/ keeps every dynamic route (/api/*, /health, later /mcp) and serves dist/ as Static Assets.
import { defineConfig } from 'astro/config'

export default defineConfig({
  srcDir: './site',
  publicDir: './site/public',
  outDir: './dist',
  output: 'static',
  trailingSlash: 'never',
  // 'file' writes developers.html rather than developers/index.html. Together with
  // html_handling "drop-trailing-slash" in wrangler.jsonc every page lives at a path without a slash.
  build: { format: 'file' },
  devToolbar: { enabled: false },
  server: { host: '127.0.0.1', port: 4321 },
  vite: {
    server: {
      // `npm run dev:site` proxies dynamic routes to `npm run dev:worker` (wrangler dev, port 8787).
      proxy: {
        '/api': 'http://127.0.0.1:8787',
        '/health': 'http://127.0.0.1:8787',
        '/mcp': 'http://127.0.0.1:8787',
      },
    },
  },
})
