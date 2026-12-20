// The owner's recovery signing tool. Local only: no network, no account. It never prints or logs the private
// key, the passphrase, or anything but the one token it was asked for (and, for keygen, the public key).
//
//   node scripts/recovery-authorize.mjs keygen  --dir <private folder> --name <name>
//   node scripts/recovery-authorize.mjs pubkey  --key <file>
//   node scripts/recovery-authorize.mjs sign    --key <file> --env staging|rehearsal --checkpoint <worker name>
//                                               --action suspend|recreate|reopen|resolve --args '<json>' --expect '<json>'
//                                               [--minutes 1..15]
//   node scripts/recovery-authorize.mjs inspect <token>       shows the claims (no secret in them) before use
//   node scripts/recovery-authorize.mjs hash workspace <id>   a held workspace's hash, to release it by hash
//
// The key file is an Ed25519 private key in encrypted PKCS#8 PEM (PBES2: PBKDF2 with AES-256-CBC), mode 600, in a
// folder that only its owner can enter (mode 700), outside the repository. The
// passphrase is read from the terminal without echo; TLK_RECOVERY_PASSPHRASE is accepted for disposable test keys
// only, and a key generated that way is marked disposable in its name. --expect is the `expect` object a status
// run of the recovery Workflow prints; --args are the exact arguments of the call.
import { generateKeyPairSync, createPrivateKey, createPublicKey } from 'node:crypto'
import { readFileSync, writeFileSync, mkdirSync, lstatSync, openSync, closeSync, existsSync } from 'node:fs'
import { isAbsolute, join, resolve } from 'node:path'
import { claimsFor, sign, wellFormedClaims, fromB64url, ADMIN_ACTIONS, SCOPES, MAX_LIFETIME_MS } from '../src/checkpoint/authz.ts'
import { subjectHash } from '../src/app/control.ts'

const ROOT = resolve(new URL('..', import.meta.url).pathname)
export class Refused extends Error {}
const refuse = m => { throw new Refused(m) }
const MIN_PASSPHRASE = 12

function outsideRepo(path, what) {
  if (typeof path !== 'string' || !isAbsolute(path)) refuse(`${what} must be an absolute path`)
  const abs = resolve(path)
  if (abs === ROOT || abs.startsWith(ROOT + '/')) refuse(`${what} may not be inside the repository`)
  return abs
}
function privateDir(dir) {
  const abs = outsideRepo(dir, '--dir')
  if (!existsSync(abs)) mkdirSync(abs, {recursive: true, mode: 0o700})
  const st = lstatSync(abs)
  if (!st.isDirectory()) refuse('--dir must be a folder')
  if ((st.mode & 0o077) !== 0) refuse('--dir must be accessible by its owner only (mode 700)')
  return abs
}
function keyFile(path) {
  const abs = outsideRepo(path, '--key')
  let st
  try { st = lstatSync(abs) } catch { refuse('the key file is missing') }
  if (!st.isFile()) refuse('the key file must be a regular file (not a link)')
  if ((st.mode & 0o077) !== 0) refuse('the key file must be readable by its owner only (mode 600)')
  const dir = lstatSync(join(abs, '..'))
  if ((dir.mode & 0o077) !== 0) refuse('the key file\'s folder must be accessible by its owner only (mode 700)')
  return abs
}
const checkPassphrase = p => { if (typeof p !== 'string' || p.length < MIN_PASSPHRASE) refuse(`the passphrase must have at least ${MIN_PASSPHRASE} characters`); return p }

export function keygen({dir, name, passphrase, disposable = false}) {
  if (!/^[a-z0-9-]{1,40}$/.test(name ?? '')) refuse('--name must be lowercase letters, digits and dashes')
  const d = privateDir(dir)
  const base = disposable ? `${name}-disposable` : name
  const path = join(d, `${base}.key`)
  if (existsSync(path)) refuse('a key with this name exists; a key is never overwritten')
  const {privateKey} = generateKeyPairSync('ed25519', {privateKeyEncoding: {type: 'pkcs8', format: 'pem', cipher: 'aes-256-cbc', passphrase: checkPassphrase(passphrase)}})
  const fd = openSync(path, 'wx', 0o600)
  try { writeFileSync(fd, privateKey) } finally { closeSync(fd) }
  return {path, publicKey: publicKeyOf(path, passphrase)}
}
function load(path, passphrase) {
  try { return createPrivateKey({key: readFileSync(keyFile(path), 'utf8'), format: 'pem', passphrase: checkPassphrase(passphrase)}) }
  catch (e) { if (e instanceof Refused) throw e; return refuse('the key could not be decrypted (wrong passphrase or not a key file)') }
}
export function publicKeyOf(path, passphrase) {
  const key = load(path, passphrase)
  if (key.asymmetricKeyType !== 'ed25519') refuse('not an Ed25519 key')
  return createPublicKey(key).export({format: 'jwk'}).x
}
const json = (text, what) => { try { return JSON.parse(text) } catch { return refuse(`${what} is not JSON`) } }
export async function signToken({key, passphrase, env, checkpoint, action, args, expect, minutes = 15, now = Date.now()}) {
  if (!SCOPES.includes(env)) refuse(`--env must be ${SCOPES.join(' or ')}`)
  if (!ADMIN_ACTIONS.includes(action)) refuse(`--action must be one of ${ADMIN_ACTIONS.join(', ')}`)
  const m = Number(minutes)
  if (!Number.isInteger(m) || m < 1 || m * 60_000 > MAX_LIFETIME_MS) refuse('--minutes must be 1 to 15')
  const claims = claimsFor({env, checkpoint}, {action, args: typeof args === 'string' ? json(args, '--args') : args,
    expect: typeof expect === 'string' ? json(expect, '--expect') : expect}, now, m * 60_000)
  if (!wellFormedClaims(claims)) refuse('the claims are malformed (check --checkpoint, --args and --expect)')
  const k = load(key, passphrase)
  return sign(k.toCryptoKey({name: 'Ed25519'}, false, ['sign']), claims)
}
// What a token authorizes, for the owner to read before sending it. Claims hold no secret.
export function inspect(token) {
  const [payload] = String(token).split('.')
  const claims = json(new TextDecoder().decode(fromB64url(payload)), 'the token')
  return {...claims, issued: new Date(claims.issued_at).toISOString(), expires: new Date(claims.not_after).toISOString()}
}

async function readPassphrase(prompt) {
  if (process.env.TLK_RECOVERY_PASSPHRASE !== undefined) return process.env.TLK_RECOVERY_PASSPHRASE
  if (!process.stdin.isTTY) refuse('no terminal to read the passphrase from')
  process.stderr.write(prompt)
  process.stdin.setRawMode(true)
  process.stdin.resume()
  let out = ''
  return new Promise((ok, fail) => {
    const onData = buf => {
      for (const ch of buf.toString('utf8')) {
        if (ch === '\r' || ch === '\n') { done(); return ok(out) }
        if (ch === '\u0003') { done(); return fail(new Refused('cancelled')) }
        if (ch === '\u007f') out = out.slice(0, -1); else out += ch
      }
    }
    const done = () => { process.stdin.setRawMode(false); process.stdin.pause(); process.stdin.off('data', onData); process.stderr.write('\n') }
    process.stdin.on('data', onData)
  })
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [cmd, ...rest] = process.argv.slice(2)
  const opt = k => rest.includes('--' + k) ? rest[rest.indexOf('--' + k) + 1] : undefined
  try {
    if (cmd === 'keygen') {
      const disposable = process.env.TLK_RECOVERY_PASSPHRASE !== undefined
      const p1 = await readPassphrase('New passphrase: ')
      if (!disposable && p1 !== await readPassphrase('Repeat: ')) refuse('the passphrases differ')
      const {path, publicKey} = keygen({dir: opt('dir'), name: opt('name'), passphrase: p1, disposable})
      console.log(`key written: ${path}\npublic key (RECOVERY_PUBLIC_KEY): ${publicKey}`)
    } else if (cmd === 'pubkey') {
      console.log(publicKeyOf(opt('key'), await readPassphrase('Passphrase: ')))
    } else if (cmd === 'sign') {
      const token = await signToken({key: opt('key'), passphrase: await readPassphrase('Passphrase: '), env: opt('env'), checkpoint: opt('checkpoint'),
        action: opt('action'), args: opt('args'), expect: opt('expect'), minutes: opt('minutes') ?? 15})
      console.log(token)
    } else if (cmd === 'inspect') {
      console.log(JSON.stringify(inspect(rest[0]), null, 2))
    } else if (cmd === 'hash' && rest[0] === 'workspace' && /^wsp_[0-9a-f]{32}$/.test(rest[1] ?? '')) {
      console.log(await subjectHash('workspace', rest[1]))
    } else refuse('usage: recovery-authorize.mjs keygen|pubkey|sign|inspect|hash ...')
  } catch (e) {
    console.error(`recovery-authorize: refused: ${e instanceof Refused ? e.message : 'unexpected error'}`)
    process.exit(1)
  }
}
