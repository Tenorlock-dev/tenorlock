# TENORLOCK · Commitment lab
**v0.1.0 | Local prototype | Synthetic data only**

Can an agent tell how much it can still promise? This experiment compares a proposed expense with the uncommitted part of a fictional wallet. The narrative is still being researched. Nothing here moves money.

## Try it offline
Use Node.js 24.12 or later in the 24.x line. Run from the folder containing package.json. No package installation, Cloudflare login or private key is needed for this path.

```sh
node --test "test/*.test.mjs"
node scripts/local.mjs
```

Open http://127.0.0.1:8787/ (or /lab) and try 200, 150, then 150.000001. Expect a 50 DEMO shortfall, an exact fit, then a one-micro shortfall. Under "When they fall due", the 7-day window shows 250 overdue, 250 due within the window and 200 later. Switch to 1 or 30 days to see the groups move. Without `npm ci`, the four MCP SDK tests in test/mcp.test.mjs are skipped, not failed. The local MCP endpoint needs Wrangler (below). Stop with Ctrl+C. In-memory SQLite resets at every restart. An experimental SQLite warning on some Node versions is expected.

## Verify the Cloudflare target separately
Stop the offline server first. With npm registry access, run the following from the project root.

```sh
npm install
npm run check
npm test
npm run db:local
npm run dev:worker
```

Use the URL printed by Wrangler. `dev:worker` first builds the Astro site into dist/ (the `build` command in wrangler.jsonc), then serves the site, /lab, /health and /api/v1/*. `npm run test:site` builds and checks dist/. `npm run dev:site` runs the Astro dev server on port 4321 and proxies /api and /health to `npm run dev:worker` on 8787. Astro telemetry is turned off in the npm scripts. Run migrations and dev from the same folder. Local D1 persists in .wrangler, separate from the in-memory demo. Keep the generated package-lock.json after validation and use npm ci on subsequent clean installs. The all-zero D1 ID is a local placeholder used only by the top level of wrangler.jsonc.

## Run the private app locally (two Workers)
The private app needs two Workers running together: `tenorlock-app` (wrangler.app.jsonc) and `tenorlock-checkpoint` (wrangler.checkpoint.jsonc), which holds the recovery checkpoint as a Durable Object. Without the checkpoint Worker, every private request fails closed with 503. Everything stays on 127.0.0.1 with synthetic data.

The simplest way is the local stack. It applies both databases' migrations, builds the dashboard, writes three synthetic secrets to a file inside its scratch folder, and starts both Workers in one `wrangler dev` session behind a local Access stand-in:
```bash
node scripts/p7-local.mjs
```
Open http://127.0.0.1:8788. `P7_PORT_BASE=8800` moves all its ports, and `P7_NO_CHECKPOINT=1` starts the app alone, prints the refusals and stops. With the stack running, `node scripts/p7-journey.mjs` runs the end-to-end journey (`P7_ORIGIN` points it at another port base).

To run the two Workers by hand instead, pass both configs to one session:
```bash
npx wrangler dev -c wrangler.app.jsonc -c wrangler.checkpoint.jsonc --local
```
The app config must come first. The app then needs its variables and the three required secrets (`INVITED_OPERATORS`, `RECEIPT_KEYS`, `LOG_PSEUDONYM_KEY`) from an untracked `--env-file`; scripts/p7-local.mjs shows the synthetic values it uses. Neither config has a remote environment, and nothing is deployed from them without the owner's approval for that gate.

## Public site deploys (owner decision D10)
Two remote environments live in wrangler.jsonc. Each has its own D1 database holding only the synthetic demo seed. Never run a bare `wrangler deploy`: always pass `--env`.

| Environment | Worker | Deploy | Who may run it |
|---|---|---|---|
| dev | `tenorlock-public-dev` (its workers.dev URL is kept out of git: ask the owner) | `npm run deploy:dev` | Any time, for development previews |
| main | `tenorlock-public-main` | `npx wrangler deploy --env main` | Only with the owner's explicit permission for that deploy |

The dev Worker runs a bot guard first (decision D11): robots.txt disallows everything, crawlers and scripted clients get 403, and every response is marked noindex. A plain `curl` against dev therefore gets 403; send a browser user agent to check it by hand. main has no guard.

To go live, the owner moves the tenorlock.com custom domain from `tenorlock-soon` (the coming soon page) to `tenorlock-public-main`. Moving it back is the rollback.

## Project map
- src/core.ts performs exact fixed-point arithmetic and the schedule projection. Since P3 it also holds the pure domain engine: the two-asset registry (testnet ETH at 18 decimals, testnet USDG at 6), strict amount and date parsing, obligation rules, the assessment with reliability and freshness, agent-facing presentation and the coverage report.
- src/import.ts validates import files and rows and diffs them against the register. It is pure like src/core.ts and writes nothing.
- src/app/ is the private app Worker (P4, local only). It handles Access JWT checks, workspace-scoped storage, agent tokens and grants, export and deletion, restore safeguards, log redaction and limits, and serves the Vue dashboard from app/ (P7) as static assets. It has its own wrangler.app.jsonc, which has no remote environment and placeholder database IDs, so nothing can be deployed from it yet. src/checkpoint/ is the separate `tenorlock-checkpoint` Worker (wrangler.checkpoint.jsonc, D33): one SQLite Durable Object holding the recovery checkpoint, with no routes or public URL. The app reaches it through a binding. migrations-ledger/ and migrations-control/ hold its two schemas, and scripts/d1.mjs runs them on SQLite for the tests.
- src/demo.ts is the demo snapshot service shared by REST and MCP. src/demo-tools.ts holds the two MCP tools without the SDK, and src/mcp.ts registers them with the SDK at /mcp.
- src/worker.ts serves the read-only GET API and loads src/mcp.ts only for /mcp. Workers Static Assets serves the Astro build in dist/. worker-configuration.d.ts is generated by `npx wrangler types`. Rerun it after changing wrangler.jsonc.
- site/ is the public website (Astro, static output, decision D3): pages/, layouts/, tests/, and public/ (the lab at public/lab/index.html, plus the _headers security headers). astro.config.mjs configures it. See docs/WEBSITE-PLAN.md.
- migrations/0001_demo.sql creates and seeds the disposable example, and 0002_schedule.sql adds its UTC due dates. Never apply them to a real ledger.
- scripts/ runs the same Worker against a small SQLite adapter.
- test/ checks the domain, SQL constraints, response handling and UI script.
- coming-soon/ is the separate coming soon Worker (`tenorlock-soon`) that serves tenorlock.com until the handover. It has its own wrangler.jsonc: deploy it only from inside that folder.
- docs/ holds the owner's local working documents: product definition (PRODUCT.md), HTTP and MCP contract (CONTRACT.md), roadmap, plans, decisions and evidence. It is never committed, so every docs/ reference in this README points to the owner's local copy.

## Verification record
Nine tests passed with Node 24.24, built-in SQLite and an in-memory UI harness. The first test environment had no socket binding and no npm registry access. Real browser layout, TypeScript checking, Wrangler, D1 emulation and deployment remain unverified. No lockfile was fabricated. This repository uses native Worker handlers and plain HTML to keep the offline path dependency-free. Vue, Hono and MCP are follow-up choices.

### W0 record · 2026-12-18 · Node 24.15.0, npm 11.12.1
Local:
- `npm install` created package-lock.json. Wrangler 4.176.0, TypeScript 5.9.3, Astro 7.5.2.
- `npm run check` (tsc) passed with no errors.
- `npm test` and `node test/lab.test.mjs`: 9 of 9 passed after the lab moved to site/public/lab/index.html, byte for byte (same SHA-256).
- `npm run test:site`: 8 of 8 passed.
- `npm audit` reports 4 moderate advisories in css-what, pulled in through svgo by Astro at build time. The only fix npm offers is a downgrade to Astro 5, so none was applied.

Emulated (Wrangler local, workerd, local D1):
- `npm run db:local` applied 0001_demo.sql.
- `/api/v1/demo` JSON for 200, 150 and 150.000001 DEMO was identical across three runs: Wrangler before the change, Wrangler after, and the offline adapter.
- `/`, `/lab` and `/health` return 200. `/lab/`, `/lab/index.html` and `/index.html` redirect (307) to the path without a slash.
- An unknown page returns 404 with the site 404 page. Unknown `/api/*` returns the Worker's JSON 404. POST returns 405 get_only.
- `_headers` security headers are on static pages. API responses keep `Cache-Control: no-store`.
- In a real Chromium browser at 1024x768, /lab rendered, the 150 check returned an exact fit, and the console showed no CSP errors.

Remote: none. No Cloudflare resource, deploy, DNS change or Robinhood Chain call was made.

### P0 record · 2026-12-18 · Node 24.15.0, npm 11.12.1
This record adds the MVP baseline (MVP-PLAN P0) to the W0 record above. Both together are the P0 evidence.

Local:
- `npm ci` from package-lock.json installed 268 packages cleanly in a scratch copy of package.json and the lockfile (Wrangler 4.176.0, TypeScript 5.9.3, Astro 7.5.2). The existing node_modules was left in place. `npm ls` there shows one extraneous package, tslib 2.9.1, which is not in the lockfile.
- `npm run check` (tsc with the DOM lib) passed.
- `wrangler types` generated runtime types for the top level and both envs (`DB: D1Database`, plus `ASSETS` for dev). src/core.ts and src/worker.ts also pass tsc against those runtime types with no DOM lib. The generated file is not adopted into tsconfig yet: that changes the type-check setup that site/worker shares, and is planned for P2 when the Worker gains MCP.
- `node test/lab.test.mjs` and `npm test`: 9 of 9 passed. `npm run test:site`: 32 of 32 passed.

Emulated (Wrangler local, workerd, local D1 in an isolated `--persist-to` folder):
- `wrangler d1 migrations apply tenorlock-lab --local` applied 0001_demo.sql.
- Eight requests were compared with the offline SQLite adapter: proposals 200, 150 and 150.000001 DEMO, the default, proposal 0, a repeated proposal, /health and an unknown /api route. Status codes and bodies were byte-identical, all with `Cache-Control: no-store`. POST returned 405 get_only.
- In a Chromium browser, /lab was checked at 320x700, 375x812 (mobile emulation) and 1280x800. No width scrolled sideways. Keyboard only (type, Enter, then Tab to the button and Enter): 150 fit exactly and 150.000001 was short by 0.000001 DEMO. The console showed no errors. At 320 px the header's Status link wraps to a second line, which is cosmetic.

Remote: none. No Cloudflare resource, deploy, DNS change or Robinhood Chain call was made.

### P1 record · 2026-12-18 · Node 24.15.0, Wrangler 4.176.0
ROADMAP milestone 1 (MVP-PLAN P1): make time visible.

Changes: migrations/0002_schedule.sql (due_at column, checked format, dates for rows 01 to 05), `projectSchedule` and `utcInstant` in src/core.ts (pure), GET /api/v1/demo/schedule in src/worker.ts, the "When they fall due" section in site/public/lab/index.html, test/schedule.test.mjs (11 tests), 4 UI tests added to test/lab.test.mjs, and the route in docs/CONTRACT.md.

Local:
- `npm run check` passed. `npm test`: 24 of 24 (13 in lab.test.mjs, 11 in schedule.test.mjs). `npm run test:site`: 32 of 32.
- At 7 days: 250 overdue, 250 within the window, 200 later, reconciling to 700, with 150 available after all commitments and reserve, equal to the v0.1 figure. The 1- and 30-day windows and both boundaries are covered. So are invalid and repeated days, a missing due date (explicit 503 schedule_incomplete), settled and cancelled rows, malformed dates, storage failure, a stale UI response, and the v0.1 default response byte for byte.
- Three deliberate bugs were each caught by the tests: an exclusive cutoff, a due date equal to asOf counted as overdue, and a removed stale-response guard.

Emulated (Wrangler local, workerd, local D1 in an isolated `--persist-to` folder):
- The first version of the due_at format check used one long GLOB pattern. Node's SQLite accepted it, but D1 rejected the migration with "LIKE or GLOB pattern too complex", so the check now uses strftime(). D1 and Node's SQLite also differ on 24:00:00, which Node keeps as is, so hour 24 is excluded explicitly. Under D1 the final migration applied, and it rejected "soon", an empty string, a leading space, a date without a time, a +00:00 offset, 2026-02-30 and 24:00:00, while accepting 2026-12-31T23:59:59Z.
- 14 requests, including the schedule at 1, 7 and 30 days, the default window, and invalid and repeated days, were byte-identical with the offline adapter. POST to the schedule returned 405.
- In a Chromium browser, /lab at 375x812 and 1280x800 showed the grouped schedule with no sideways scrolling and no console errors. With the keyboard alone, the window selector changed to 30 days and updated the groups. The full-horizon check still read "Short by 50.00 DEMO."

Remote: none. Remote D1 databases (tenorlock-lab-dev and tenorlock-lab-main) do not have 0002 yet. Until it is applied there, the schedule route on those Workers returns 503 snapshot_unavailable while /api/v1/demo keeps working. Applying it is a remote action that needs the owner's approval.

### P2 record · 2026-12-18 · Node 24.15.0, Wrangler 4.176.0
ROADMAP milestone 2 (MVP-PLAN P2), local MCP, including the D9 agent demonstration. Synthetic data only.

Changes:
- src/demo.ts, the service shared by REST and MCP.
- src/demo-tools.ts and src/mcp.ts. The /mcp route in src/worker.ts uses a dynamic import, so the REST path never loads the SDK.
- `formatUnits` in src/core.ts.
- test/mcp-tools.test.mjs (7 tests, SDK-free) and test/mcp.test.mjs (4 tests through the SDK client, skipped without the SDK).
- docs/CONTRACT.md updated.
- Shared files:
  - package.json gains `dependencies` agents 0.37.1, @modelcontextprotocol/server 2.4.0 and zod 4.6.7 (exact), and package-lock.json is updated.
  - wrangler.jsonc gains `compatibility_flags: ["nodejs_als"]` and `/mcp` in the top-level `run_worker_first`.
  - tsconfig.json now uses the generated Workers types (worker-configuration.d.ts), drops the DOM lib and sets `skipLibCheck`, because SDK declarations reference Node's Buffer.

Local:
- `npm run check` passed. `npm test`: 35 of 35. `npm run test:site`: 32 of 32.
- In a copy with no node_modules, `node --test "test/*.test.mjs"` gave 31 passed and 4 skipped (the SDK client tests), with 0 failed.
- REST and MCP parity: `check_affordability` structuredContent, without display, summary and notice, serializes byte-identical to /api/v1/demo for 200 and 150 DEMO, both in-process and through the SDK client.
- Three outcomes are distinguishable. An invalid argument gives `isError` with invalid_proposal, a storage failure gives `isError` with snapshot_unavailable and no figures, and a shortfall is a normal result.
- Correction to the P1 record: the offline command is `node --test "test/*.test.mjs"`. `node --test test/` fails because Node does not accept a directory there.

Emulated (Wrangler local, workerd, local D1, port 8797):
- Startup first failed with `No such module "node:async_hooks"` (imported by the Agents SDK stateless handler). It was fixed with the `nodejs_als` flag alone, not full `nodejs_compat`.
- MCP Inspector 2.19.0 CLI (installed in a scratch folder, not the project; the one-week-old release rather than 2.20.0, published the same day) completed `initialize`, `tools/list` and `tools/call`. It listed both tools as read-only. It got 200 DEMO short by 50, 150 an exact fit, and proposal 0 an `isError` invalid_proposal.
- Agent demonstration (D9):
  - Setup:
    - Client: a command-line MCP client in non-interactive mode.
    - Connection: only the local /mcp server. No other tools and no user or project settings.
    - Model: one hosted language model. Its provider is the only one that received the synthetic demo data.
  - Question: "I have an opportunity to hire another agent for $200. Considering my existing commitments, can I afford it?"
  - Finding, before the fix: in 5 runs against the first tool output (atomic units only), every agent called `check_affordability` with "200000000" (or "150000000") and stated the right verdict. But 3 of 5 answers listed open obligations as 550 instead of 700, so their tables did not add up. All 5 also offered spending advice, such as using the reserve or cutting obligations. The client passes the model `structuredContent`, not the text block, so the model re-added the atomic amounts itself.
  - Fix (tool output only; the arithmetic is unchanged): structuredContent gained `display` (human DEMO figures) and `summary` (the explanation). The descriptions and server instructions now say to quote rather than recompute, and that TENORLOCK gives no spending advice.
  - After the fix, all 5 runs passed. The three 200 runs called `check_affordability` with "200000000" and answered that it does not fit, 50 DEMO short, because 1000 - 700 (five obligations) - 150 reserve = 150. The two 150 runs answered an exact fit, with 0 left. Every answer called the figures synthetic DEMO, not dollars, and none gave spending advice.
  - Transcripts and a summary are kept locally, outside the repository.
- Measurements:
  - Bundle (`wrangler deploy --dry-run`, no upload): 1,338.78 KiB, 225.03 KiB gzip. The REST-only part alone is about 5 KiB (2 KiB gzip), so the MCP SDK is nearly the whole bundle. Rechecked on 2026-12-18: the Workers Free size limit is 64 MiB uncompressed, with no compressed limit (see docs/evidence/P0-P2-REPORT.md).
  - Client-side wall time against local workerd (300 calls each, after warm-up): REST demo median 5.4 ms (p95 7.0), schedule 5.2 ms (p95 6.6), MCP tools/list 5.2 ms (p95 6.8), MCP check_affordability 5.5 ms (p95 7.4). These are local timings, not Cloudflare CPU time.

Blocked or not done:
- Cloudflare CPU time per call and cold start need a deployed Worker, which was not authorized at this stage.
- The dev Worker's bot guard (site/worker/dev-guard.ts) does not forward /mcp yet, so /mcp on the dev URL would fall through to static assets. Scripted MCP clients get 403 there in any case.
- `npm audit` still reports the 4 moderate advisories already in the W0 record.

Remote: none. No Cloudflare resource, deploy, DNS change or Robinhood Chain call was made.
