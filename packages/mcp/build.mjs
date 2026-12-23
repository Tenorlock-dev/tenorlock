// Builds the one file of the npm package from main.ts, the tool in src/public-mcp and the engine in src/core.ts.
//
//   node packages/mcp/build.mjs [folder]     writes tenorlock-mcp.mjs into packages/mcp/dist, or into the given folder
//
// It refuses to build when the versions differ, when the file would still load a package or name a folder outside this
// repository, or when the third-party notices do not name exactly the software that is built in.
import { build } from 'vite'
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join, resolve } from 'node:path'

const here = fileURLToPath(new URL('.', import.meta.url)), root = join(here, '../..')
const read = path => readFileSync(path, 'utf8')
export const FILE = 'tenorlock-mcp.mjs'

export function versionProblem(packageJson, serverSource) {
  const wanted = JSON.parse(packageJson).version, found = /SERVER_INFO = \{[^}]*\bversion: '([^']+)'/.exec(serverSource)?.[1]
  return wanted === found ? null : `package.json has version ${wanted}, the server says ${found}`
}

// The software in a list of source files: the packages they lie in, and what those packages have built in themselves.
// The MCP SDK marks each built-in file with a comment that names the package and its version.
export function builtIn(files) {
  const parts = new Set()
  for (const file of files) {
    const at = file.lastIndexOf('/node_modules/')
    if (at < 0) continue
    const name = /^(?:@[^/]+\/)?[^/]+/.exec(file.slice(at + 14))[0]
    parts.add(`${name} ${JSON.parse(read(join(file.slice(0, at), 'node_modules', name, 'package.json'))).version}`)
    for (const [, inner] of read(file).matchAll(/^\/\/#region .*\/\.pnpm\/([^/]+)\//gm)) {
      const [, inside, version] = /^(.+?)@([^_@]+)/.exec(inner.replace('+', '/'))
      parts.add(`${inside} ${version}`)
    }
  }
  return [...parts].sort()
}
export const noticed = notices => [...notices.matchAll(/^={80}\n(\S+ \S+) \(.+\)\n={80}$/gm)].map(m => m[1]).sort()

// The engine's table of known assets is not used by this tool and stays out.
const withoutAssets = {name: 'without-assets', enforce: 'pre',
  resolveId: id => /(^|\/)assets\.ts$/.test(id) ? '\0no-assets' : null,
  load: id => id === '\0no-assets' ? 'export const CHAIN_ID = 0, ASSETS = Object.freeze([])' : null}

export async function buildPackage(folder = join(here, 'dist')) {
  const problem = versionProblem(read(join(here, 'package.json')), read(join(root, 'src/public-mcp/server.ts')))
  if (problem) throw new Error(problem)
  const result = await build({configFile: false, envDir: false, root: here, logLevel: 'warn', plugins: [withoutAssets],
    ssr: {noExternal: true, target: 'node'},
    build: {ssr: 'main.ts', write: false, target: 'node22', minify: false, sourcemap: false,
      rollupOptions: {output: {format: 'es', codeSplitting: false, banner: '#!/usr/bin/env node'}}}})
  const [chunk, ...more] = [result].flat().flatMap(r => r.output)
  if (more.length) throw new Error(`one file expected, also got ${more.map(o => o.fileName).join(', ')}`)
  const loads = [...chunk.imports, ...chunk.dynamicImports].filter(name => !name.startsWith('node:'))
  if (loads.length) throw new Error(`the file would still load ${loads.join(', ')}`)
  // The file names its sources in comments. With linked packages these would show folders of this computer.
  if (/^\/\/ (?:\.\.)?\//m.test(chunk.code)) throw new Error('a source lies outside this repository')
  const used = Object.entries(chunk.modules).filter(([, m]) => m.renderedLength > 0).map(([id]) => id.split('?')[0])
  const parts = builtIn(used), named = noticed(read(join(here, 'THIRD-PARTY-NOTICES.txt')))
  if (parts.join() !== named.join()) throw new Error(`built in: ${parts.join(', ')}; named in the notices: ${named.join(', ')}`)
  mkdirSync(folder, {recursive: true})
  const file = join(folder, FILE)
  writeFileSync(file, chunk.code)
  chmodSync(file, 0o755)
  return {file, parts, own: used.filter(f => !f.includes('/node_modules/') && !f.startsWith('\0')).map(f => f.slice(root.length).replace(/^\//, '')).sort()}
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const {file, parts, own} = await buildPackage(process.argv[2] && resolve(process.argv[2]))
  console.log(`${file}\nfrom ${own.join(', ')}\nwith ${parts.join(', ')}`)
}
