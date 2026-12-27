// The npm package @tenorlock-dev/mcp: how it is built, what the packed file contains, and that it installs without a network.
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { without } from './packages.mjs'

const skip = without(['vite', '@modelcontextprotocol/server', 'zod'])
const ROOT = fileURLToPath(new URL('..', import.meta.url)), PACKAGE = join(ROOT, 'packages/mcp')
const text = path => readFileSync(join(ROOT, path), 'utf8')
const TEMP = mkdtempSync(join(tmpdir(), 'tenorlock-npm-'))
after(() => rmSync(TEMP, {recursive: true, force: true}))
const folder = name => mkdtempSync(join(TEMP, name + '-'))
const manifest = JSON.parse(text('packages/mcp/package.json'))
const load = () => import('../packages/mcp/build.mjs')

// npm as it comes with the Node that runs the tests, with a home and a cache of its own and never a network.
function npm(command, args, cwd, home) {
  const env = {PATH: `${dirname(process.execPath)}:${process.env.PATH}`, HOME: home, npm_config_cache: join(home, 'cache'), npm_config_userconfig: join(home, '.npmrc'),
    npm_config_offline: 'true', npm_config_update_notifier: 'false', npm_config_audit: 'false', npm_config_fund: 'false'}
  return {env, run: input => spawnSync(command, args, {cwd, env, input, encoding: 'utf8', timeout: 60_000})}
}
// The package folder as it would be published, built fresh, packed and unpacked again.
let packed
async function pack() {
  if (packed) return packed
  const {buildPackage} = await load()
  const work = folder('pack'), source = join(work, 'source'), home = join(work, 'home'), out = join(work, 'out')
  for (const f of ['home', 'out', 'open']) mkdirSync(join(work, f))
  cpSync(PACKAGE, source, {recursive: true, filter: path => !path.startsWith(join(PACKAGE, 'dist'))})
  const built = await buildPackage(join(source, 'dist'))
  writeFileSync(join(source, 'dist/tenorlock-mcp.mjs.map'), '{}')   // must not be taken along
  writeFileSync(join(source, '.env'), 'X=1')
  const {status, stdout, stderr} = npm('npm', ['pack', '--json', '--pack-destination', out], source, home).run()
  assert.equal(status, 0, stderr)
  const tarball = join(out, JSON.parse(stdout)[0].filename)
  execFileSync('tar', ['xzf', tarball, '-C', join(work, 'open')])
  const files = readdirSync(join(work, 'open'), {recursive: true, withFileTypes: true}).filter(f => !f.isDirectory())
    .map(f => join(f.parentPath, f.name).slice(join(work, 'open/package').length + 1)).sort()
  return packed = {work, tarball, built, files, open: join(work, 'open/package')}
}

test('NPK1. the build gives the same bytes twice, from the one engine and the shared rules, and loads no package', {skip}, async () => {
  const {buildPackage, FILE} = await load()
  const [a, b] = [folder('a'), folder('b')]
  const {own} = await buildPackage(a)
  await buildPackage(b)
  const code = readFileSync(join(a, FILE), 'utf8')
  assert.ok(code === readFileSync(join(b, FILE), 'utf8'))
  assert.deepEqual(own, ['packages/mcp/main.ts', 'packages/mcp/package.json', 'src/chain/address.ts', 'src/chain/balance.ts', 'src/chain/keccak.ts', 'src/chain/rpc.ts', 'src/chain/transfers.ts', 'src/claims.ts', 'src/core.ts',
    'src/local-mcp/format.ts', 'src/local-mcp/matching.ts', 'src/local-mcp/network.ts', 'src/local-mcp/networks.ts', 'src/local-mcp/repeating.ts', 'src/local-mcp/server.ts', 'src/local-mcp/store.ts',
    'src/local-mcp/tools.ts', 'src/local-mcp/workspace.ts', 'src/public-mcp/check-payment.ts', 'src/public-mcp/server.ts', 'src/records.ts', 'src/repeats.ts', 'src/scenarios.ts'])
  assert.match(code, /^#!\/usr\/bin\/env node\n/)
  assert.deepEqual([...code.matchAll(/^import .* from ["']([^"']+)["']/gm)].map(m => m[1]), ['node:process', 'node:crypto', 'node:fs', 'node:os', 'node:path', 'node:dns', 'node:net'])
  // Of the last two only how names are looked up and how long a connection may take. Nothing is opened with them.
  assert.match(code, /^import \{ setDefaultResultOrder \} from "node:dns";\nimport \{ setDefaultAutoSelectFamilyAttemptTimeout \} from "node:net";$/m)
  // The part for saved figures is loaded with the first call that needs it. Nothing else is loaded while running.
  assert.deepEqual([...code.matchAll(/await import\(([^)]*)\)/g)].map(m => m[1]), ['"node:sqlite"'])
  assert.ok(statSync(join(a, FILE)).mode & 0o111)
  // The start file holds no calculation: it only connects the shared server.
  assert.doesNotMatch(text('packages/mcp/main.ts'), /BigInt|assess|balance|reserve/)
})

test('NPK2. software missing from the notices stops the build, and the version comes from package.json', {skip}, async () => {
  const {builtIn, noticed} = await load()
  assert.doesNotMatch(text('packages/mcp/main.ts'), /\d+\.\d+\.\d+/)      // the running program is asked for it in NPS1
  const notices = text('packages/mcp/THIRD-PARTY-NOTICES.txt')
  const {built} = await pack()
  assert.deepEqual(noticed(notices), built.parts)
  assert.deepEqual(built.parts.map(p => p.split(' ')[0]), ['@modelcontextprotocol/core', '@modelcontextprotocol/server', 'ajv', 'ajv-formats', 'content-type', 'fast-deep-equal', 'fast-uri', 'json-schema-traverse', 'zod'])
  assert.notDeepEqual(noticed(notices.replace('ajv 8.18.0 (', 'ajv 8.17.0 (')), built.parts)
  assert.deepEqual(builtIn([join(ROOT, 'src/core.ts')]), [])
  // The license texts that are on the disk are in the notices word for word.
  for (const name of ['@modelcontextprotocol/server', 'zod']) assert.ok(notices.includes(text(`node_modules/${name}/LICENSE`).trim()), name)
  assert.equal(text('node_modules/@modelcontextprotocol/core/LICENSE'), text('node_modules/@modelcontextprotocol/server/LICENSE'))
  assert.equal(text('packages/mcp/LICENSE'), text('LICENSE'))
})

test('NPK3. the packed file holds exactly six files, and its package.json has no install scripts and no dependencies', {skip}, async () => {
  const {files, open} = await pack()
  assert.deepEqual(files, ['CHANGELOG.md', 'LICENSE', 'README.md', 'THIRD-PARTY-NOTICES.txt', 'dist/tenorlock-mcp.mjs', 'package.json'])
  const published = JSON.parse(readFileSync(join(open, 'package.json'), 'utf8'))
  assert.deepEqual(published, manifest)
  assert.deepEqual(Object.keys(published).filter(k => /dependencies|gypfile|bundle/i.test(k)), [])
  // The only script refuses to publish the folder itself. npm does not run it for the packed file, nor on installation.
  assert.deepEqual(Object.keys(published.scripts), ['prepublishOnly'])
  assert.match(published.scripts.prepublishOnly, /exit 1$/)
  assert.deepEqual([published.publishConfig, published.repository], [{access: 'public'}, {type: 'git', url: 'git+https://github.com/Tenorlock-dev/tenorlock.git', directory: 'packages/mcp'}])
  assert.ok(readFileSync(join(open, 'CHANGELOG.md'), 'utf8').includes(`\n## ${published.version}\n`))
  assert.deepEqual([published.name, published.license, published.bin], ['@tenorlock-dev/mcp', 'Apache-2.0', {'tenorlock-mcp': 'dist/tenorlock-mcp.mjs'}])
  assert.doesNotMatch(readFileSync(join(open, 'dist/tenorlock-mcp.mjs'), 'utf8'), /sourceMappingURL/)
  // Of the what-if module only the single question is inside: no comparison of several, no largest fall, no words of another program.
  const program = readFileSync(join(open, 'dist/tenorlock-mcp.mjs'), 'utf8')
  assert.match(program, /simulateLocal/); assert.doesNotMatch(program, /compareScenarios|largestFall|breakEven|fitsAtBps|dueTimeline|Computed in this browser/)
  // Every command in the README names this package in this version.
  const readme = readFileSync(join(open, 'README.md'), 'utf8'), named = readme.match(/@[\w-]+\/mcp@[\w.]+/g)
  assert.deepEqual([...new Set(named)], [`${published.name}@${published.version}`])
  assert.doesNotMatch(readme, /[\u2013\u2014]|\{[A-Z]{3}/)
})

const at = '@', FORBIDDEN = {
  'an email address': [/[\w.+-]+@[\w-]+\.(?:com|org|net|io|dev|me)\b/, `someone${at}example.com`],
  'a home path': [/(?:\/home\/|\/Users\/|[A-Z]:\\Users\\)\w/, '/home/' + 'someone/x'],
  'a private key': [/-----BEGIN [A-Z ]*PRIVATE KEY/, '-----BEGIN ' + 'PRIVATE KEY-----'],
  'an access token': [/\b(?:npm_[A-Za-z0-9]{30,}|gh[pousr]_[A-Za-z0-9]{30,}|github_pat_\w{20,}|sk-[A-Za-z0-9-]{20,}|AKIA[A-Z0-9]{16}|eyJ[\w-]{15,}\.eyJ)/, 'npm_' + 'a1'.repeat(18)],
  'a password or key with a value': [/\b(?:password|passwd|secret|api[_-]?key|auth[_-]?token)\b["']?\s*[:=]\s*["'][^"'\s]{6,}["']/i, 'api_key: "' + 'abcdef123"'],
  'an address on a chain': [/0x[0-9a-fA-F]{40}\b/, '0x' + 'ab'.repeat(20)],
  'development data': [/\b46630\b|\btestnet\b|robinhood|\.workers\.dev|localhost:\d/i, 'Test' + 'net'],
  'an internal reference': [/\bdocs\/|\bD\d{2,3}\b(?!["'\]])/, 'see D' + '101']
}
const CONTACT = `info${at}tenorlock.com`   // the public contact address, the only one allowed
const findings = content => Object.entries(FORBIDDEN).filter(([, [pattern]]) => pattern.test(content.replaceAll(CONTACT, ''))).map(([name]) => name)

// The wallet reading needs two networks, and the program says which: exactly these names, numbers, contracts and hosts. Whatever else
// looks like one is refused as before. Each is written here once more by hand, so a change in the table is noticed.
const NETWORKS = {
  addresses: ['0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168', '0x7E955252E15c84f5768B83c41a71F9eba181802F'],
  lines: ['network("robinhood", 4663, "Robinhood Chain", "https://rpc.mainnet.chain.robinhood.com", "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168")',
    'network("robinhood-testnet", 46630, "Robinhood Chain Testnet", "https://rpc.testnet.chain.robinhood.com", "0x7E955252E15c84f5768B83c41a71F9eba181802F")'],
  names: ['robinhood: "Robinhood Chain"', '"robinhood-testnet": "Robinhood Chain Testnet"', 'network === "robinhood-testnet"', String.raw`must be \"robinhood\" or \"robinhood-testnet\"`]
}
const withoutNetworks = code => [...NETWORKS.lines, ...NETWORKS.names].reduce((rest, line) => { assert.equal(rest.split(line).length, 2, `exactly once: ${line}`); return rest.replace(line, () => '') }, code)
// The README and the changelog name the networks too: how many times in each, and only in these words. The setting takes no other names.
const SAID = {'README.md': [['`robinhood` for Robinhood Chain, or `robinhood-testnet` for its test network', 1], ['"TENORLOCK_NETWORK": "robinhood"', 1], ['TENORLOCK_NETWORK=robinhood ', 2], ['on Robinhood Chain.', 1]], 'CHANGELOG.md': [['on Robinhood Chain or its test network', 1]]}
const withoutNames = (file, words) => (SAID[file] ?? []).reduce((rest, [name, n]) => { assert.equal(rest.split(name).length - 1, n, `${file}: ${name}`); return rest.replaceAll(name, '') }, words)
// The addresses of the documents about JSON and of the licences are no hosts the program talks to.
const DOCUMENTS = /^https?:\/\/(?:(?:www\.)?json-schema\.org|datatracker\.ietf\.org|github\.com|raw\.githubusercontent\.com|openid\.net|standardschema\.dev)(?:\/|$)/

test('NPK4. nothing internal, personal or secret in the packed files or in the sources that become public', {skip}, async () => {
  for (const [name, [, planted]] of Object.entries(FORBIDDEN)) assert.ok(findings(`text\n  ${planted}\n text`).includes(name), `the search finds ${name}`)
  const {files, open} = await pack()
  const program = readFileSync(join(open, 'dist/tenorlock-mcp.mjs'), 'utf8')
  for (const f of files.filter(f => f !== 'dist/tenorlock-mcp.mjs')) assert.deepEqual(findings(withoutNames(f, readFileSync(join(open, f), 'utf8'))), [], f)
  assert.deepEqual(findings(withoutNames('README.md', readFileSync(join(open, 'README.md'), 'utf8') + ' robinhood')), ['development data'], 'any other place is found')
  assert.deepEqual(findings(withoutNetworks(program)), [], 'the program, apart from the two networks')
  assert.throws(() => withoutNetworks(program.replaceAll('46630', '46631'))); assert.throws(() => withoutNetworks(program + NETWORKS.lines[0]))
  assert.deepEqual(findings(withoutNetworks(program + ' const x = "0x' + 'ab'.repeat(20) + '", y = 46630')), ['an address on a chain', 'development data'], 'a third address or a second use is found')
  for (const f of ['main.ts', 'build.mjs', 'tsconfig.json']) assert.deepEqual(findings(text('packages/mcp/' + f)), [], f)
})

const HELLO = '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-11-25","capabilities":{},"clientInfo":{"name":"test","version":"0"}}}\n'
const CALL = '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"check_payment","arguments":{"unit":"USD","balance":"9000","reserve":"1000","commitments":[{"amount":"7500"}],"payment":"700"}}}\n'

test('NPK5. it installs from the packed file into an empty place without a network, and starts by its command, through npx and globally', {skip}, async () => {
  const {tarball, work} = await pack()
  const home = join(work, 'clean-home'), app = join(work, 'app'), prefix = join(work, 'global')
  for (const f of [home, app, prefix]) mkdirSync(f)
  writeFileSync(join(app, 'package.json'), '{"private":true}')
  const installed = npm('npm', ['install', tarball], app, home).run()
  assert.equal(installed.status, 0, installed.stderr)
  assert.deepEqual(readdirSync(join(app, 'node_modules')).filter(f => !f.startsWith('.')), ['@tenorlock-dev'])
  assert.equal(npm('npm', ['install', '-g', '--prefix', prefix, tarball], app, home).run().status, 0)
  for (const [command, args, cwd] of [[join(app, 'node_modules/.bin/tenorlock-mcp'), [], app], ['npx', ['tenorlock-mcp'], app], ['npx', ['-y', '-p', tarball, 'tenorlock-mcp'], home], [join(prefix, 'bin/tenorlock-mcp'), [], home]]) {
    const {status, stdout, stderr} = npm(command, args, cwd, home).run(HELLO + CALL)
    const answers = stdout.trim().split('\n').map(line => JSON.parse(line))
    assert.deepEqual([status, stderr, answers.length, answers.find(a => a.id === 2)?.result.structuredContent.shortfall], [0, '', 2, '200'], command + ' ' + args.join(' '))
  }
})

test('NPK6. the program can open one kind of connection, in one place, with five questions, and only when the settings name a wallet', {skip}, async () => {
  const {open} = await pack(), code = readFileSync(join(open, 'dist/tenorlock-mcp.mjs'), 'utf8'), plain = code.replace(/^\s*(?:\/\/|\*|\/\*).*$/gm, '')
  assert.deepEqual([...plain.matchAll(/https?:\/\/[^\s"'`)\\]+/g)].map(m => m[0]).filter(u => !DOCUMENTS.test(u) && /^https?:\/\/[\w-]+(?:\.[\w-]+)+/.test(u)).sort(), ['https://rpc.mainnet.chain.robinhood.com', 'https://rpc.testnet.chain.robinhood.com'])
  assert.deepEqual([...plain.matchAll(/(?<![.\w])fetch\)?\(/g)].length, 1); assert.match(plain, /return \(outside\.fetch \?\? fetch\)\(to, \{/)
  assert.doesNotMatch(plain, /WebSocket|XMLHttpRequest|EventSource|node:(?:https?|tls|dgram|http2)\b|\bcreateConnection\b|sendBeacon|child_process/)
  assert.deepEqual([...new Set(plain.match(/\beth_\w+/g))].sort(), ['eth_call', 'eth_chainId', 'eth_getBalance', 'eth_getBlockByNumber', 'eth_getLogs'])
  assert.doesNotMatch(plain, /eth_send|eth_sign|personal_|wallet_(?:send|sign|request|switch|add)|privateKey|mnemonic/i)
  // Without the settings the tool does not exist; a program that is only asked for its tools sends nothing.
  const ask = env => { const {stdout, status} = spawnSync(process.execPath, [join(open, 'dist/tenorlock-mcp.mjs')], {env: {PATH: process.env.PATH, TENORLOCK_DATA_DIR: folder('data'), ...env}, input: HELLO + '{"jsonrpc":"2.0","id":3,"method":"tools/list"}\n', encoding: 'utf8', timeout: 20_000}); assert.equal(status, 0); return stdout.trim().split('\n').map(l => JSON.parse(l)) }
  const names = r => r.find(a => a.id === 3).result.tools.map(t => t.name), told = r => r.find(a => a.id === 1).result.instructions, none = ask({}), some = ask({TENORLOCK_NETWORK: 'robinhood', TENORLOCK_RPC_URL: 'https://node.example/k3y-nobody-sees', TENORLOCK_WALLET: '0x' + '1'.repeat(40)})
  assert.deepEqual(names(some).filter(n => !names(none).includes(n)), ['read_balance', 'compare_payments', 'confirm_match']); assert.doesNotMatch(told(none), /read_balance/); assert.match(told(some), /read_balance/)
  assert.doesNotMatch(JSON.stringify(some), /k3y-nobody-sees|node\.example|0x1{40}/)
})
