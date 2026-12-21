// The holder lab page (public, free). Output goes to lab/dist, which the tenorlock-holder-lab Worker serves as
// static assets (wrangler.lab.jsonc). The gated modules are built separately by lab/build.mjs into
// lab/dist/premium/ and are never part of this bundle: the page loads them by URL only after a pass exists.
import { defineConfig, type Plugin } from 'vite'
import vue from '@vitejs/plugin-vue'
import { fileURLToPath } from 'node:url'
import { realAssetMarker } from './asset-gate.ts'

const CORE = fileURLToPath(new URL('../src/core.ts', import.meta.url))
const LAB_ASSETS = fileURLToPath(new URL('./src/lab-assets.ts', import.meta.url))

// Keeps the real asset registry out of the public lab bundles (the page and the gated modules; the lab Worker's own
// server code is not a public file and keeps the full engine): when the engine (src/core.ts) imports its registry,
// these bundles get lab/src/lab-assets.ts instead. Fails closed: the build stops if the swap did not happen or if a
// bundled chunk or asset still carries a real asset marker. Files that bypass the bundle (index.html, which Vite emits
// after this hook, and everything copied from public/) are checked by the gate in lab/build.mjs (lab/asset-gate.ts).
export function labAssets(): Plugin {
  let swapped = false, sawCore = false
  return {
    name: 'tenorlock-lab-assets',
    enforce: 'pre',
    resolveId(source, importer) {
      if (importer && importer.split('?')[0] === CORE) {
        sawCore = true
        if (source === './assets.ts') { swapped = true; return LAB_ASSETS }
      }
      return null
    },
    generateBundle(_options, bundle) {
      if (sawCore && !swapped) this.error('lab build: the engine was bundled without the lab asset registry')
      for (const [name, file] of Object.entries(bundle)) {
        const text = file.type === 'chunk' ? file.code : typeof file.source === 'string' ? file.source : new TextDecoder().decode(file.source)
        const hit = realAssetMarker(text)
        if (hit) this.error(`lab build: ${name} carries ${hit}`)
      }
    }
  }
}

export default defineConfig({
  root: new URL('.', import.meta.url).pathname,
  plugins: [labAssets(), vue()],
  build: {
    outDir: 'dist', emptyOutDir: true, sourcemap: false,
    // No injected inline script and no data: URLs, so the CSP can stay script-src 'self' and img-src 'self'.
    modulePreload: {polyfill: false},
    assetsInlineLimit: 0
  }
})
