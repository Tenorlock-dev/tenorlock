// Builds the holder lab: first the locked-state sample (a static image of the holder view on the example numbers,
// rendered from the gated modules), then the public page into lab/dist (or the folder given as the first argument),
// then each gated module as its own single file under premium/ (compare.js, timeline.js). The gated modules are
// built apart from the page, so nothing in the public bundle can contain them; a test checks this. Only the
// rendered sample ships: lab/public/sample.svg and its alt text in lab/src/sample-alt.ts, both checked in and
// compared with a fresh rendering by the tests (which build into a temporary folder and never rewrite them).
import { build } from 'vite'
import { fileURLToPath } from 'node:url'
import { resolve, join, dirname } from 'node:path'
import { readFileSync, writeFileSync, renameSync, rmSync } from 'node:fs'
import { renderSample, sampleAltModule } from './src/premium/sample.ts'
import { labAssets } from './vite.config.ts'
import { gateOutput, assertNoAssetMarker, removeStaleStaging } from './asset-gate.ts'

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
  // The sample is rendered in Node with the full engine, so it is checked before it reaches the source tree.
  const alt = sampleAltModule(sample)
  try { assertNoAssetMarker('sample.svg', sample.svg); assertNoAssetMarker('sample-alt.ts', alt) }
  catch (error) { console.error(error.message); process.exit(1) }
  writeIfChanged(join(root, 'public/sample.svg'), sample.svg)
  writeIfChanged(join(root, 'src/sample-alt.ts'), alt)
}

// Everything is built into a staging folder next to the output (its last part is named dist, so it is ignored like
// any build output). The gate then scans every staged file, index.html and the public/ copies included: on a real
// asset marker the staging folder is deleted and the build fails, leaving the served output as it was; only a clean
// build replaces it. A failed build of any kind removes the staging folder too.
removeStaleStaging(dirname(out))
const stagingRoot = join(dirname(out), `.lab-build-${process.pid}`)
const staging = join(stagingRoot, 'dist')
// An interrupted build removes its staging folder too.
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.once(signal, () => { rmSync(stagingRoot, {recursive: true, force: true}); process.exit(1) })
try {
  await build({configFile: join(root, 'vite.config.ts'), logLevel: 'warn', build: {outDir: staging, emptyOutDir: true}})
  for (const name of ['compare', 'timeline']) {
    await build({configFile: false, root, logLevel: 'warn', publicDir: false, plugins: [labAssets()],
      build: {outDir: join(staging, 'premium'), emptyOutDir: false, sourcemap: false, minify: true, copyPublicDir: false,
        lib: {entry: join(root, 'src/premium', `${name}.ts`), formats: ['es'], fileName: () => `${name}.js`}}})
  }
  gateOutput(staging, out)
  rmSync(stagingRoot, {recursive: true, force: true})
} catch (error) {
  rmSync(stagingRoot, {recursive: true, force: true})
  console.error(error instanceof Error ? error.message : error)
  process.exit(1)
}
