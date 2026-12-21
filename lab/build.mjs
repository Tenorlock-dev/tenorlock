// Builds the holder lab: first the locked-state sample (a static image of the holder view on the example numbers,
// rendered from the gated modules), then the public page into lab/dist (or the folder given as the first argument),
// then each gated module as its own single file under premium/ (compare.js, timeline.js). The gated modules are
// built apart from the page, so nothing in the public bundle can contain them; a test checks this. Only the
// rendered sample ships: lab/public/sample.svg and its alt text in lab/src/sample-alt.ts, both checked in and
// compared with a fresh rendering by the tests (which build into a temporary folder and never rewrite them).
import { build } from 'vite'
import { fileURLToPath } from 'node:url'
import { resolve, join } from 'node:path'
import { readFileSync, writeFileSync, renameSync } from 'node:fs'
import { renderSample, sampleAltModule } from './src/premium/sample.ts'

const root = fileURLToPath(new URL('.', import.meta.url))
const out = process.argv[2] ? resolve(process.argv[2]) : join(root, 'dist')

// The sample is written into the source tree only by the plain build (no output folder given), so a build into a
// temporary folder (as the tests do) never changes the checked-in files it is compared with.
if (!process.argv[2]) {
  const sample = renderSample()
  const writeIfChanged = (path, text) => {
    let old = null
    try { old = readFileSync(path, 'utf8') } catch { /* first build */ }
    if (old !== text) { writeFileSync(path + '.tmp', text); renameSync(path + '.tmp', path) }
  }
  writeIfChanged(join(root, 'public/sample.svg'), sample.svg)
  writeIfChanged(join(root, 'src/sample-alt.ts'), sampleAltModule(sample))
}

await build({configFile: join(root, 'vite.config.ts'), logLevel: 'warn', build: {outDir: out, emptyOutDir: true}})
for (const name of ['compare', 'timeline']) {
  await build({configFile: false, root, logLevel: 'warn', publicDir: false,
    build: {outDir: join(out, 'premium'), emptyOutDir: false, sourcemap: false, minify: true, copyPublicDir: false,
      lib: {entry: join(root, 'src/premium', `${name}.ts`), formats: ['es'], fileName: () => `${name}.js`}}})
}
