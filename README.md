# TENORLOCK

**Prototype | Robinhood Chain Testnet only | Synthetic data only**

Can an agent tell how much it can still promise? TENORLOCK keeps a register of what a wallet has already committed (obligations with due dates, reserves, escrow) and compares a proposed payment with the part of the balance that is still uncommitted. Agents ask through MCP or a small REST API, and every answer shows its arithmetic, its freshness and what it does not know.

TENORLOCK only reads. It never signs, holds keys, moves money or gives spending advice. Missing data stays unknown and is never turned into zero, and no AI model decides an outcome.

## Status
- This is an early prototype. All data in this repository is synthetic, and the only chain it reads is the public Robinhood Chain Testnet.
- The public website and a small demo (`/lab`) are built for Cloudflare Workers. tenorlock.com currently serves a coming soon page; the full site is not live yet.
- The private app (operator dashboard, agent REST tools and MCP) runs locally. It is not open to the public.
- Work proceeds in numbered phases and gates (see the glossary below). Each remote step needs the maintainer's explicit approval.

## Try it offline
Use Node.js 24 (see `.nvmrc`). No package installation, account, network access or key is needed for this path.

```sh
node --test "test/*.test.mjs"
node scripts/local.mjs
```

Open http://127.0.0.1:8787/lab and try 200, 150, then 150.000001. Expect a 50 DEMO shortfall, an exact fit, then a shortfall of one micro-unit. Under "When they fall due", switch between 1, 7 and 30 days to see obligations move between overdue, due in the window and later.

Without `npm ci`, the tests that need the MCP SDK or other packages are skipped, not failed. Stop the server with Ctrl+C. Its in-memory SQLite resets at every restart.

## Run with Wrangler
With npm registry access, from the project root:

```sh
npm ci
npm run check
npm test
npm run db:local
npm run dev:worker
```

`dev:worker` builds the Astro site into `dist/` and serves the site, `/lab`, `/health`, `/api/v1/*` and the demo MCP endpoint at `/mcp` from local workerd with a local D1 database. `npm run test:site` builds and checks the website.

## Run the private app locally
The private app is two Workers: `tenorlock-app` (`wrangler.app.jsonc`) and `tenorlock-checkpoint` (`wrangler.checkpoint.jsonc`), which holds the recovery checkpoint in a Durable Object. Without the checkpoint Worker, every private request fails closed with 503.

The local stack applies both databases' migrations, builds the dashboard, writes synthetic secrets to an untracked scratch file and starts both Workers behind a local stand-in for Cloudflare Access:

```sh
node scripts/p7-local.mjs
```

Open http://127.0.0.1:8788. With the stack running, `node scripts/p7-journey.mjs` runs the end-to-end journey: an operator registers a wallet and obligations, an agent checks an amount, and the operator replays the agent's receipt. Everything stays on 127.0.0.1 with synthetic data.

## Project map
| Path | What it is |
|---|---|
| `src/core.ts` | The pure domain engine: exact fixed-point amounts, the two-asset registry (testnet ETH, testnet USDG), obligations, assessment, freshness, the schedule and the coverage report |
| `src/assets.ts` | The asset registry as data only, read and re-exported by `src/core.ts`; the public lab build swaps in its own one-asset table |
| `src/import.ts`, `src/csv.ts` | Import validation and the preview diff, for JSON and CSV. Pure |
| `src/app/` | The private app Worker: Access JWT checks, workspace-scoped storage, agent tokens and grants, the register, imports, signed replay receipts, the RPC ceiling, log pseudonyms, export and deletion, and restore safeguards |
| `src/checkpoint/` | The `tenorlock-checkpoint` Worker: one SQLite Durable Object holding the recovery checkpoint, with no public route |
| `src/chain/` | A dependency-free, read-only Robinhood Chain Testnet reader: Keccak-256, EIP-55 checks and a small JSON-RPC client |
| `app/` | The operator dashboard (Vue), served by the app Worker as static assets |
| `src/worker.ts`, `src/demo*.ts`, `src/mcp.ts` | The public demo Worker: read-only REST and a two-tool MCP endpoint over a fixed synthetic snapshot |
| `site/` | The public website (Astro, static output) |
| `coming-soon/` | The coming soon page Worker, with its own Wrangler config |
| `migrations/` | The disposable demo database. `migrations-ledger/` and `migrations-control/` are the private app's two schemas. Migrations are append-only |
| `deploy/`, `scripts/render-staging.mjs`, `scripts/deploy-lint.mjs` | The staging template, its renderer and a lint that refuses any config a gate does not allow. Real IDs and hostnames are never committed |
| `scripts/` | Local servers, the journey, measurement tools and the gate probes |
| `test/` | Node test runner suites. The default path needs no dependencies |

## Glossary
- **P0 to P8**: build phases. P0 baseline, P1 schedule, P2 local MCP, P3 domain engine, P4 private app and authorization, P5 register and imports, P6 chain reader (P6A in the app, P6B a live testnet check, now closed), P7 agent tools and dashboard, P8 staging.
- **G1, G2a, G2b, G2c, G3**: the gates of P8, each approved separately. G1 is a deployment with chain reads off, G2a checks the Access perimeter and workspace isolation, G2b allows testnet chain reads, G2c rehearses recovery, and G3 is the step after that.
- **C0, N, K**: C0 is the restricted fallback build of the app (the rollback target), N is the full app build, and K is the recovery checkpoint.
- **D21 to D26** (only in `scripts/p6b-*.mjs` and their tests): labels of the individual approvals that each live P6B run needed. The scripts compare and record them as opaque strings.

## Security
See [SECURITY.md](SECURITY.md) to report a vulnerability.

## License
Licensed under the Apache License 2.0. See [LICENSE](LICENSE).
