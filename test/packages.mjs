// Which installed packages the holder lab tests may count on. The suite also runs in a checkout with nothing
// installed: there, a test that needs a package skips with a reason naming it, and everything else still runs.
//
// The rule looks only at the packages on disk, never at whether a build or an import worked:
//   no node_modules at all         the test skips
//   node_modules with the package  the test runs
//   node_modules without it        the test runs too, and fails: an incomplete install never hides a test
// So a broken build, a syntax error or a wrong import in this repository is always a failure.
import { existsSync, lstatSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
export const CURVES = '@noble/curves'
export const LAB_BUILD = ['vite', '@vitejs/plugin-vue', 'vue']
// Every package the lab tests need. When anything is installed, all of them must be (checked in lab-guards).
export const LAB_PACKAGES = [CURVES, ...LAB_BUILD, 'wrangler']

// Anything named node_modules in this checkout counts, an empty folder or a dangling link included: only its absence is
// "not installed". A parent folder's packages are not looked at.
export const installed = (root = ROOT) => lstatSync(join(root, 'node_modules'), {throwIfNoEntry: false}) !== undefined
export const present = (name, root = ROOT) => existsSync(join(root, 'node_modules', name, 'package.json'))
// The value for a test's skip option: false to run, or the reason naming the missing packages.
export const without = (names, root = ROOT) => installed(root) ? false : `${[names].flat().join(', ')} not installed (run npm ci)`

// Some lab modules import the curve library when they load, although most of what they export never calls it. With
// nothing installed, this lets those modules load: the library is replaced by a stand-in that throws on any use, so
// no signature can be made or checked with it. Only that one specifier is replaced, and never when node_modules
// exists. Call it before importing such a module. Recovery in src/lab/signature.ts turns every error into null, the
// answer for a refused signature, so a test that signs or recovers must skip, one that expects a refusal included.
export function curvesStandIn(root = ROOT) {
  if (installed(root)) return false
  const stub = `const refuse = () => { throw new Error('${CURVES} not installed') }
    export const secp256k1 = new Proxy({}, {get: refuse, has: refuse, ownKeys: refuse})`
  registerHooks({resolve: (specifier, context, next) => specifier === `${CURVES}/secp256k1.js`
    ? {url: 'data:text/javascript,' + encodeURIComponent(stub), shortCircuit: true} : next(specifier, context)})
  return true
}
