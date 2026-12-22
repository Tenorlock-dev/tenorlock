// Which installed packages the tests may count on. The suite also runs in a checkout with nothing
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
// What the MCP routes load on the server side, and the client the tests talk to them with. The client comes with a
// normal npm ci as a required peer dependency of agents.
export const MCP_ROUTE = ['@modelcontextprotocol/server', 'agents', 'zod']
export const MCP_CLIENT = '@modelcontextprotocol/client'
// The dashboard: its store and components, its template parser (a dependency of vue), and its build.
export const VUE = 'vue'
export const VUE_PARSER = '@vue/compiler-dom'
export const APP_BUILD = ['vite', '@vitejs/plugin-vue', VUE, '@tailwindcss/vite', 'tailwindcss']
// Every package any test needs. When anything is installed, all of them must be (checked in package-guards).
export const TEST_PACKAGES = [...new Set([...LAB_PACKAGES, ...MCP_ROUTE, MCP_CLIENT, VUE_PARSER, ...APP_BUILD])]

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

// How the guards read a test file (its comments removed), so that no file goes back to deciding a skip by itself. They
// read text, so they catch the ways this is usually written, not every way it could be.
//
// The word skip, a name starting with it, or todo may appear only as the shared rule's own value: `const x = without(...)`
// on a line of its own, and `{skip: x}`, `{skip}` or `{skip: without(...)}`. Any other use is returned, whatever it is
// called on. A title written as test('...') on one line is not read, and `allowed` lists the exact pieces of one file
// that are about something else, or that join such a reason with the shared rule.
export function ownSkips(source, allowed = []) {
  source = source.replace(/\btest\('(?:[^'\\\n]|\\.)*'/g, "test(''")
  for (const piece of allowed) source = source.replaceAll(piece, '')
  const rule = /^const (\w+) = without\([^()]*\)[ \t]*$(?!\s*(?:\|\||&&|\?|\.))/gm
  const names = [...source.matchAll(rule)].map(m => m[1])
  const rest = source.replace(rule, '').replace(/\{ ?skip: without\([^()]*\) ?\}/g, '{}')
    .replace(/\{ ?skip(?:: (\w+))? ?\}/g, (all, name = 'skip') => names.includes(name) ? '{}' : all).replace(/= skip \? null : await import\(/g, '')
  return rest.split('\n').filter(line => /\b(?:skip\w*|todo)\b/i.test(line)).map(line => line.trim())
}

// Nor may an error of an import or a build be caught, which is how such an error would turn into a skip. Returns the
// piece that does it, or false: a try with a catch around the import, a .catch or a .then with a second function after
// it, or allSettled around it. A local shorthand such as `const load = () => import('x')` counts where it is called.
export function catchesImport(source) {
  const own = [...source.matchAll(/\b(?:const|let)\s+(\w+)\s*=\s*(?:async\s*)?(?:\([^()\n]*\)|\w+)\s*=>\s*(?:await\s+)?\(?import\s*\(/g)].map(m => m[1])
  const load = String.raw`(?<![.\w$])(?:${['import', 'require', ...own].join('|')})\s*\(`
  // Read twice: up to the next `} catch` with no other try before it, and by finding the try's own closing bracket.
  // The first does not depend on counting brackets, which a regular expression in the block can upset.
  const near = new RegExp(String.raw`\btry\s*\{(?:(?!\}\s*(?:catch|finally)\b)[\s\S])*?(?:${load}|build\.mjs)(?:(?!\btry\s*\{|\}\s*finally\b)[\s\S])*?\}\s*catch\b`).exec(source)
  if (near) return near[0].slice(0, 120)
  for (const m of source.matchAll(/\btry\s*\{/g)) {
    const end = closing(source, m.index + m[0].length - 1)
    if (/^\s*catch\b/.test(source.slice(end)) && new RegExp(load + String.raw`|build\.mjs`).test(source.slice(m.index, end))) return source.slice(m.index, m.index + 120)
  }
  for (const m of source.matchAll(new RegExp(load, 'g'))) {
    const piece = source.slice(m.index, m.index + 120)
    if (/\ballSettled\s*\([^)]*$/.test(source.slice(Math.max(0, m.index - 300), m.index))) return piece
    let end = closing(source, m.index + m[0].length - 1)
    for (let next; (next = /^[\s,)\]]*\.\s*(catch|then|finally)\s*(?=\()/.exec(source.slice(end, end + 300))); end = closing(source, end + next[0].length))
      if (next[1] === 'catch' || (next[1] === 'then' && hasTwoArguments(source, end + next[0].length))) return piece
  }
  return false
}
// The index just after the bracket that closes the one at `at`. What `past` passes over is not counted.
function closing(source, at) {
  let depth = 0
  for (let i = at; i < source.length; i++) {
    const last = past(source, i)
    if (last > i) i = last
    else if ('([{'.includes(source[i])) depth++
    else if (')]}'.includes(source[i]) && --depth === 0) return i + 1
  }
  return source.length
}
// Whether the call whose opening bracket is at `at` has a second argument (a trailing comma is not one).
function hasTwoArguments(source, at) {
  for (let i = at + 1, end = closing(source, at) - 1; i < end; i++) {
    const last = past(source, i)
    if (last > i) i = last
    else if ('([{'.includes(source[i])) i = closing(source, i) - 1
    else if (source[i] === ',') return /\S/.test(source.slice(i + 1, end))
  }
  return false
}
// The last index of the quoted text, the negated class of a regular expression ([^}]) or the escaped character that
// starts at `i`, or `i` itself when none does.
const PASSED = /(['"])(?:(?!\1)[^\\\n]|\\.)*\1|\[\^(?:[^\]\\\n]|\\.)*\]|\\[^]/y
function past(source, i) {
  PASSED.lastIndex = i
  return PASSED.test(source) ? PASSED.lastIndex - 1 : i
}
