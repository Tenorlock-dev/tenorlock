# TENORLOCK

**The commitment layer for the agent economy**

A balance shows what is there now. It does not show what is already promised. TENORLOCK subtracts open commitments and a reserve from a balance and says whether one more payment fits. It is for people, and for the AI agents that work for them.

```
Available = Balance - Open commitments - Reserve
```

TENORLOCK calculates and can keep records. It holds no wallet keys, moves no money and gives no spending advice. Missing data stays unknown and is never turned into zero, and no AI model decides a result.

## What you can use today
| | What it is for |
|---|---|
| [Scenario Lab](https://tenorlock.com/lab) | One quick question, in your browser. It keeps nothing |
| [Dashboard](https://tenorlock.com/dashboard) | Your own plan, in your browser: commitments, also repeating ones, payments and budgets. You can keep the records in the browser or save them as a file |
| [TENORLOCK MCP](https://tenorlock.com/agents) | A package for AI apps that runs on your computer. Agents can check a payment, share a budget, put money on hold and look 31 days ahead when something repeats. If you set it up, it also reads the ETH or USDG balance of one wallet on Robinhood Chain |
| [Holder dashboard](https://tenorlock.com/access) | More views of the same plan, for wallets that hold the required amount of the TENORLOCK token. The token is an optional extra and does not change a result |

What works and what does not: https://tenorlock.com/status

**The official npm package is [`@tenorlock-dev/mcp`](https://www.npmjs.com/package/@tenorlock-dev/mcp).** Installation, tools and limits are in its [README](packages/mcp/README.md).

A budget or a hold is an entry in your TENORLOCK records. It puts no limit on a wallet, card or bank account.

## What is in this repository
- **In use:** the source of the npm package, and the calculation rules in `src/core.ts`, `src/claims.ts`, `src/repeats.ts` and `src/scenarios.ts`. Also the Worker for the holder check (`src/lab/`).
- **For developers, on your own computer:** a demo server with a small REST API and an MCP endpoint. It knows only fixed, made-up data.
- **Not open to the public:** a private app with an operator dashboard and agent access. You can run it locally with synthetic data.
- **Not here:** the present pages of tenorlock.com and lab.tenorlock.com, and the source of the dashboard and the holder dashboard. `site/`, `coming-soon/` and `lab/` contain earlier versions of these pages.

All wallets, obligations, workspaces and identities in the demos and tests are synthetic.

## Try the demo server
Use Node.js 24.12 or later (see `.nvmrc`). This path runs offline and needs no installed packages. The demo is separate from the products above and never needs real account data.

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

`dev:worker` builds the website in `site/`, an earlier version, into `dist/` and serves it together with `/lab`, `/health`, `/api/v1/*` and the demo MCP endpoint at `/mcp` from local workerd with a local D1 database. `npm run test:site` builds and checks that website.

## Run the private app locally
The private app is two Workers: `tenorlock-app` (`wrangler.app.jsonc`) and `tenorlock-checkpoint` (`wrangler.checkpoint.jsonc`), which holds the recovery checkpoint in a Durable Object. Without the checkpoint Worker, every private request fails closed with 503.

The local stack applies both databases' migrations, builds the dashboard, writes synthetic secrets to an untracked scratch file and starts both Workers behind a local stand-in for Cloudflare Access:

```sh
node scripts/p7-local.mjs
```

Open http://127.0.0.1:8788. Everything stays on 127.0.0.1 with synthetic data.

## Project map
| Path | What it is |
|---|---|
| `src/core.ts` | The pure domain engine: exact fixed-point amounts, the two-asset registry (testnet ETH, testnet USDG), obligations, assessment, freshness, the schedule and the coverage report |
| `src/claims.ts`, `src/repeats.ts`, `src/scenarios.ts`, `src/records.ts` | The rules for budgets and holds, for repeating commitments and the look ahead, for what-if questions, and the format of the records file |
| `src/lab/`, `migrations-lab/` | The holder check: a Worker that reads one token balance after a signed message, and its database |
| `lab/` | An earlier version of the page for the holder check. Not what lab.tenorlock.com shows today |
| `src/assets.ts` | The asset registry as data only, read and re-exported by `src/core.ts`; the public lab build swaps in its own one-asset table |
| `src/import.ts`, `src/csv.ts` | Import validation and the preview diff, for JSON and CSV. Pure |
| `src/app/` | The private app Worker: Access JWT checks, workspace-scoped storage, agent tokens and grants, the register, imports, signed replay receipts, the RPC ceiling, log pseudonyms, export and deletion, and restore safeguards |
| `src/checkpoint/` | The `tenorlock-checkpoint` Worker: one SQLite Durable Object holding the recovery checkpoint, with no public route |
| `src/chain/` | A dependency-free, read-only reader for Robinhood Chain and its test network: Keccak-256, EIP-55 checks and a small JSON-RPC client |
| `packages/mcp/`, `src/public-mcp/`, `src/local-mcp/` | The npm package `@tenorlock-dev/mcp`: `check_payment`, the saved records, budgets and holds, and the wallet tools. The source of version 0.6.0 |
| `app/` | The operator dashboard (Vue), served by the app Worker as static assets |
| `src/worker.ts`, `src/demo*.ts`, `src/mcp.ts` | The demo Worker: read-only REST and a two-tool MCP endpoint over a fixed synthetic snapshot |
| `site/`, `coming-soon/` | Earlier versions of the website. Not what tenorlock.com shows today |
| `migrations/` | The disposable demo database. `migrations-ledger/` and `migrations-control/` are the private app's two schemas. Migrations are append-only |
| `deploy/` | Deployment templates with placeholders instead of real IDs and hostnames, and the scripts that fill and check them |
| `scripts/` | Local servers, the journey, measurement tools and the gate probes |
| `test/` | Node test runner suites. The default path needs no dependencies |

## Glossary
- **P0 to P8**: build phases. P0 baseline, P1 schedule, P2 local MCP, P3 domain engine, P4 private app and authorization, P5 register and imports, P6 chain reader (P6A in the app, P6B a live testnet check, now closed), P7 agent tools and dashboard, P8 a private test deployment.
- **G1, G2a, G2b, G2c, G3**: the gates of P8, each approved separately. G1 is a deployment with chain reads off, G2a checks the Access perimeter and workspace isolation, G2b allows testnet chain reads, G2c rehearses recovery, and G3 is the step after that.
- **C0, N, K**: C0 is the restricted fallback build of the app (the rollback target), N is the full app build, and K is the recovery checkpoint.
- **D21 to D26** (only in `scripts/p6b-*.mjs` and their tests): labels of the individual approvals that each live P6B run needed. The scripts compare and record them as opaque strings.

## Security
See [SECURITY.md](SECURITY.md) to report a vulnerability.

## Independence
TENORLOCK is independent and not affiliated with or endorsed by Robinhood.

## License
Licensed under the Apache License 2.0. See [LICENSE](LICENSE).
