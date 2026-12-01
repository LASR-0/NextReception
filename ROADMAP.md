# NextReception roadmap

The working state of the project, kept up to date between Claude sessions. Read this first, then the current brief. Keep it short: what's done, what's next, what's waiting on a decision. Detail belongs in the briefs, the code and the pull requests.

No deployment-specific details here (staff names, sites, addresses, secrets). Those stay in the local `handover/` folder.

Last updated: 1 Dec 2026

## Now

- **Brief:** 1, scaffold, API skeleton, auth and HRT sync (`handover/briefs/01-scaffold-api-auth-hrt-sync.md`)
- **Step:** work packages A and B done and pushed
- **Next:** work package F (containers and runbook): F1 and F2a done; F2b (the Dockerfile) written but untested, because this machine can't download Docker Hub's layers (connections cut after about 2.6 MB, `curl` too). What's left of E needs the real HRT key

## Waiting on Luke

| # | Decision or input | Proposed default | Status |
| --- | --- | --- | --- |
| D1 | Prisma 7.10.1 (`prisma`, `@prisma/client`, `@prisma/adapter-better-sqlite3`) with better-sqlite3 13.2.0 forced (D27) and the CLI let through by exact version (D28); `prisma.config.ts`; the `prisma-client` generator writing to a gitignored folder, run by `pnpm install`, typecheck and dev; both Prisma install scripts denied by name | Leads 6 and 7: a frozen install with scripts blocked, `prisma generate`, and a query on Node 26.13.1 | done `f23711d` |
| D2 | `DATABASE_FILE` setting (required, absolute path); the client with foreign keys on, WAL and a 5-second busy timeout, read back at startup; a missing or read-only folder stops the API naming the setting; closed on shutdown; `/health` answers 503 when the database doesn't | The settings read back as set, and foreign keys are enforced; a bad path or a file that isn't a database stops the API | done `4582699` |
| D3 | Schema: Location (with `timezone`, D9), Department, DepartmentManager, Person (with `mobile`, D10), as the data model says, every relation refusing a delete that would leave a row pointing at nothing; the first migration committed; a test helper giving each test file databases built by `prisma migrate deploy` | `hrtId` is unique; a foreign key that points nowhere is refused; migrations apply to an empty file, and a second run has nothing to do | done `f134d6d` |
| D4 | Setting table (key, value, when and by whom) and a typed list of settings in code, filled at startup from the environment variable of the same name without overwriting an admin's value (AssetCheckout's pattern); first key `EMAIL_DOMAIN` for E | A restart keeps a changed value; a setting with no value anywhere stops the API | done `cb2e938` |
| D5 | AuditEvent (`at`, `actor`, `action`, `entity`, `entityId`, `summary`, `details`) and `recordAudit`, which takes the change's own transaction; a typed list of actions (the sync's two so far) | A change and its event commit or roll back together; a failure's event, recorded after the rollback, is kept | done `83d2731` |
| D6 | `db:migrate` and `db:new-migration` scripts (the second writes the diff into a new migration without opening any database); a schema drift check in `pnpm test` | An unmigrated schema change fails the tests | done `b7d9416` |
| D7 | HRT access | Decided 30 Nov: a key from Luke's admin account, HRT's existing endpoints, no HRT changes. Four calls per sync: `/api/locations`, `/api/departments`, `/api/employees?activeOnly=true`, `/api/users` (managers come from each user's `managedDepartments` and `employeeId`) | Done 30 Nov |
| D8 | HRT key rate limit: better-auth keys default to 10 requests a day; a sync makes 4, so 10 allows the daily run and one "Sync now" | Decided 1 Dec: ask HRT's maintainer to raise this key's limit (e.g. 100 a day; a change to the key's row, not HRT's code); the sync reports HRT's 429 as "HRT's daily limit for this key is used up" either way | Done 1 Dec (limit change with HRT's maintainer) |
| D9 | Time zone: brief E.4 puts it on Location, the data model on Site | Decided 1 Dec: a `timezone` column on Location, set by the sync from the state (an unknown state fails the sync); a Site's time zone later starts from its Location's and stays editable | Done 1 Dec |
| D10 | Person has no mobile; the Evacuation screen needs one | Decided 1 Dec: add `mobile String?` to Person, from HRT's `Employee.mobile`; never logged | Done 1 Dec |
| D11 | Use HRT's real User emails where known | Decided 1 Dec: keep the derived rule; each sync counts (counts only, in its audit event) how many derived addresses differ from the person's HRT login email | Done 1 Dec |
| D12 | Bad state on one location: fail that location or the whole sync? | Decided 1 Dec: fail the whole sync, the audit event naming the location and state | Done 1 Dec |
| D13 | Sync frequency: decided 30 Nov, once a day plus "Sync now" (the brief said hourly). Remaining section 8 defaults: admin list from env, dashboard served by the API, nightly backups with 14 kept, one email domain | Decided 1 Dec (backups): nightly, 14 kept, on their own volume; where that volume lives on the server is settled in the runbook (F7) | Done 1 Dec (backup location at F7) |
| D15 | npm Dependabot can't run: its updater has Node 24.22.3 and refuses our `engines` floor `>=26.13.1` (`tool_version_not_supported`). Security updates will fail the same way | Decided 1 Dec: lower `engines.node` to `>=24.22.3`; `.nvmrc`, CI and containers stay on 26.13.1. This changes brief section 4 ("minimum pinned in `engines` and the base image"): the 26.13.1 minimum is now enforced by the base image only | Done 1 Dec |
| D16 | Socket on pull requests (brief section 4 and the A acceptance criteria) | Decided 1 Dec: skip it. The 7-day delay, blocked install scripts, exact versions and reviewed updates cover malicious packages; `socket.yml` removed. Can be revisited when B adds real dependencies | Done 1 Dec |
| D17 | How the API runs TypeScript | tsx in development, `tsc` build to plain JS for the image (AssetCheckout's pattern) | Done 1 Dec (default) |
| D18 | Structured logging | A small logger of our own (JSON lines to stdout, request id from AsyncLocalStorage, fields allow-listed rather than redacted), no new dependency | Done 1 Dec (default) |
| D19 | Security headers | `helmet` (no dependencies of its own) with a strict CSP, HSTS and no cross-origin access | Done 1 Dec (default) |
| D20 | tsx pulls in esbuild, whose `postinstall` script our settings refuse | Decided 1 Dec: deny it by name (`allowBuilds: esbuild: false`); esbuild gets its binary from its platform package and works without the script | Done 1 Dec |
| D21 | CSRF check for state-changing requests (brief C) | Decided 1 Dec: `Sec-Fetch-Site: same-origin`, falling back to `Origin` matching the host; refuse if neither is present | Done 1 Dec |
| D22 | HRT lists each app origin in `trustedOrigins` (no wildcard), so the post-login redirect back to NextReception likely needs NextReception's origin added: a one-line HRT change, against D7's "no HRT changes" | Decided 1 Dec: HRT's maintainer adds the origin when NextReception is deployed. Listed as a deploy prerequisite in the runbook (F); until then, sign-in works but people land on HRT afterwards | Done 1 Dec |
| D23 | How development gets a signed-in identity without Caddy | Decided 1 Dec: the Vite dev server's proxy adds the email header to `/api` requests, so the API has no development-only sign-in path at all | Done 1 Dec |
| D24 | How Caddy (on the host) reaches the API, given the brief's "port never published on the host" | Decided 1 Dec: like the server's other apps, the API is reached on a published host port; the compose file (F) publishes it on 127.0.0.1, but the deployer may change that. So the guarantee is a secret header Caddy sends (from its environment file): a required setting, and every request without it is refused, however the port is published. The runbook explains both. This changes brief section 4 ("the Node port is never published on the host") and the acceptance check "not reachable from the host", which becomes "refused from the host without Caddy's secret" | Done 1 Dec |
| D25 | KSB's theme and logo in the repo (brief section 4: "The KSB theme ships as an example theme") | Decided 1 Dec: neither ships. `main` stays plain Primer with nothing of KSB in it; the organisation name and logo are settings (C7). KSB's own configuration goes on a production branch at the end. This changes brief section 4. Still open: where that branch lives, since a branch of this public repo is public too | Done 1 Dec (branch location open) |
| D26 | `pnpm audit` (and so CI) fails from 1 Dec on a critical cross-spawn advisory (GHSA-ghv9-86vm-4v8m: command injection on Windows when spawning batch files). Only ESLint uses it, in development; the fix (7.1.x, 28 to 29 Nov) is under the 7-day delay until about 6 Dec | Decided 1 Dec: ignore that one advisory by its ID in `pnpm-workspace.yaml` (`auditConfig.ignoreGhsas`) until the fix matures. **On or after 6 Dec: update cross-spawn to 7.1.2 or later, and remove the entry** | Done 1 Dec (removal due 6 Dec) |
| D27 | Prisma's SQLite adapter 7.10.1 depends on better-sqlite3 12.x (12.11.1), whose install script downloads a prebuilt binary from GitHub or compiles one with node-gyp. 13.2.0 ships its binaries in the package and has no script, but is outside the adapter's declared range | Decided 1 Dec: override to 13.2.0. D1 proved the adapter works with it (query, write, transaction, rollback), and a test keeps proving it | Done 1 Dec |
| D28 | Our trust policy refuses `prisma@7.10.1`: Prisma publishes the CLI with a bot token since August (prisma/orm#30035), so it has no provenance (issue #30850, open, no fix). The rest of the release is attested; 7.9.1 fails our audit on three high advisories | Decided 1 Dec: exempt exactly `prisma@7.10.1` (`trustPolicyExclude`). **Remove it once a CLI release has provenance again**; never exempt Prisma without a version | Done 1 Dec |
| D29 | When "once a day" (D13) runs | Decided 1 Dec: at startup if the last successful sync is over 24 hours old, then every 24 hours | Done 1 Dec |
| D30 | HRT's location -1: HRT stores -1 in `TrainingRequirement.locationId` to mean "any", with a foreign key, so a location -1 row almost certainly exists, and `/api/locations` (unlike departments) doesn't filter it out. The brief only says to skip department -1 | Decided 1 Dec: skip location -1 as well as department -1; confirm with lead 4 | Done 1 Dec |
| D31 | Base image | Decided 1 Dec: build in `node:26.13.1-trixie-slim`, run in `gcr.io/distroless/nodejs26-debian13`, both by digest, as a non-root user | Done 1 Dec |
| D32 | How the server gets the image | Decided 1 Dec: built on the server from a git checkout; CI builds and Trivy-scans the same Dockerfile | Done 1 Dec |
| D33 | Secrets (HRT key, proxy secret) | Decided 1 Dec: an env file outside the repo, mode 600, named in the compose file | Done 1 Dec |
| D34 | The alert job: the brief wants admins emailed on repeated errors or a failed sync, but there's no mail route yet (IT) | Decided 1 Dec: marked alert lines in the log (failed sync, failed backup, repeated 500s); the emailing job comes with SMTP; the runbook gives a log check until then | Done 1 Dec |
| D35 | Where migrations run | Decided 1 Dec: in the API container before it serves | Done 1 Dec |
| D14 | Repository visibility (the brief said private until the open-source release is approved) | Decided 30 Nov: public now, with no deployment data in it; licence (MIT or Apache-2.0) still to choose | Done 30 Nov |

Needs live access (Luke): lead 4 (state values; also whether HRT has a location -1, see the 1 Dec log), lead 5 (the live Caddy block: Luke gathering Caddy version, config, networks, TLS and hostname from the server), lead 12 (sample of real emails).

Deploy prerequisites outside this repo (for the F runbook): NextReception's origin added to HRT's `trustedOrigins` (D22).

## Brief 1 commit map

Small commits, each tested before it's pushed. Luke pushes. Status: planned, done (with short hash) or dropped.

### A. Scaffold and supply chain

| # | Commit | Proves | Status |
| --- | --- | --- | --- |
| A1 | `.gitattributes` (`* text=auto eol=lf`) and the full `.gitignore` | `git ls-files --eol` shows `i/lf` | done `31fe95b` |
| A2 | Root `package.json` (private, `engines`, `devEngines` pnpm), `.nvmrc`, `pnpm-workspace.yaml` with the security settings, lockfile | A dependency published under 7 days ago fails the install; an unlisted build script fails | done `df6096e` |
| A3 | Shared TypeScript, lint and format config | `pnpm typecheck` and `pnpm lint` pass on an empty workspace | done `8fab605` |
| A4 | Package stubs: `packages/contract`, `apps/api`, `apps/dashboard`, plus `apps/kiosk-ios/README.md` | Workspace scripts run across all packages | done `08c5eef` |
| A5 | CI workflow: frozen install, typecheck, lint, format check, test, `pnpm audit --audit-level high`, and a check that every `package.json` uses exact versions (`saveExact` doesn't cover `pkg@range` adds) | A type error, failing test or `^` range fails CI | done `6e8aec6` |
| A6 | Dependabot (npm, Actions; Docker and Compose join in F) and Socket config | Config validates | done `d0f3839`; Socket config later removed (D16) |
| A7 | Root README with WSL setup; build, test and run commands in CLAUDE.md; commit `CLAUDE.md` and `ROADMAP.md`. Luke then creates the GitHub repo and pushes | A fresh clone builds from the README alone | done `3c6d0ef`, README follow-up `621a004` |

The OpenAPI drift check joined CI in B2 (as a test), and the image build and weekly Trivy job in F.

After the first push (Luke):
- [x] CI passes on GitHub (push runs on `3c6d0ef` and `621a004`, 30 Nov)
- [x] Socket GitHub App: skipped (D16)
- [x] Turn on Dependabot alerts and security updates in the repo settings (1 Dec)
- [ ] Check the next npm Dependabot run succeeds after the D15 fix (floor lowered to 24.22.3). It failed on 30 Nov because Dependabot's Node was below our `engines` floor
- [x] Merge Dependabot PR #1 (merged 1 Dec). A5 had pinned `pnpm/action-setup` to the v6.1.1 annotated tag object (`9bbca1e`); the PR swapped in the commit it points to (`73e4699`), the same code. The other two actions were already pinned to commits
- [x] Prove CI fails on a type error, a failing test and a `^` range (PR #2, 1 Dec: each run failed at its own step, Test, Typecheck, then Exact versions; branch deleted)

### B. API skeleton and contract

Agreed 1 Dec. `GET /api/me` gets its schema in B1 and its route in C (it needs auth); the sync routes come in E.

| # | Commit | Proves | Status |
| --- | --- | --- | --- |
| B1 | Contract: zod 4.6.7 and `@asteasolutions/zod-to-openapi` 9.1.0; the error schema and the `/api/me` response schema; `pnpm openapi` writes `packages/contract/openapi.json` (OpenAPI 3.1.0) | Lead 11: a valid spec for `/api/me` | done `dc1b82e` |
| B2 | OpenAPI drift check, as a contract test (so `pnpm test` catches it locally and in CI) | A stale `openapi.json` fails CI | done `298146b` |
| B3 | API config: environment read and validated with zod at startup | A missing or malformed value exits at once, naming it | done `58db815` |
| B4 | Express 5.3.0 app: body parsers with `inflate: false` and a size limit, request ids, one error shape (`code`, `message`, `requestId`), 404s, the Docker health check, `/api/kiosk/*` refused; drop `passWithNoTests` | Lead 10: a gzip or Brotli body is refused, an oversized body is refused, no error has a stack trace | done `9309f8b` |
| B5 | Structured JSON logs with the request id on every line (D18) | Secrets and personal data never reach the log | done `e2a0bb7` |
| B6 | Security headers on every response, errors included (D19) | Headers present on a 200, a 404 and a 500 | done `90d80e3` |

### C. Dashboard authentication

Drafted 1 Dec. The API side (C1 to C5) doesn't depend on the server; C6 waits on D23, C8 on the server details (lead 5, networking).

| # | Commit | Proves | Status |
| --- | --- | --- | --- |
| C1 | Settings: `AUTH_EMAIL_HEADER` (required), `AUTH_NAME_HEADER` (optional), `ADMIN_EMAILS` (required, comma-separated), `PUBLIC_ORIGIN` (required, the dashboard's own `https://` origin) | A missing required setting exits at once, naming it | done `7416cf8` |
| C2 | Identity: every `/api` route except `/api/kiosk` needs the email header (trimmed, lowercased, a valid email), or gets a 401 | No header, an empty one or a malformed one is refused | done `9356c08` |
| C3 | CSRF check (D21) on every `/api` request except GET, HEAD and OPTIONS: `Sec-Fetch-Site: same-origin`, or with no such header an `Origin` equal to `PUBLIC_ORIGIN`; anything else gets 403 (the contract's new `forbidden` code) | A cross-site and a same-site (sibling subdomain) POST are refused | done `990d5c7` |
| C4 | `GET /api/me`: email, name from the name header (null without one), `isAdmin` | Matches the contract; admin and non-admin both get 200 | done `d64360f` |
| C5 | `requireAdmin` for admin routes | A non-admin gets 403 | done `e2b307d` |
| C6 | Dashboard shell: Vite, React and Primer; a page showing who you're signed in as; how development gets an identity (D23) | Loads `/api/me` through the dev server | done `cc07cbe` |
| C7 | Organisation name and logo from configuration in the dashboard header: `ORGANISATION_NAME` (required) and `ORGANISATION_LOGO_FILE` (optional), `GET /api/organisation` and `/api/organisation/logo` | Nothing deployment-specific in the code | done `e4dbf3f` |
| C8a | The API requires Caddy's secret header (D24): `PROXY_SECRET` (required, 32 to 256 characters), checked on every request but `/health`, before any body is read; the dev proxy sends it too | A request without the secret is refused, identity headers or not | done `bb40850` |
| C8b | The Caddy site block file for the deployer to add by hand (`deploy/caddy/nextreception.caddy`; hostname a placeholder, the real one is in the local notes), and `deploy/caddy/test/check.sh` to test it | A forged `X-User-*` header from a browser still shows the real user, tested against Caddy 2.11.4 | done |

The content security policy is loosened for the dashboard where the API starts serving it (F), including `img-src 'self'` for the logo; in development Vite serves it.

### D. Database

Drafted 1 Dec; D9, D10 and D27 decided the same day. Prisma 7.10.1 (8 is still a release candidate; lead 6). HRT's schema checked against the data model's four synced tables: they match, and HRT holds `Employee.mobile` (D10).

| # | Commit | Proves | Status |
| --- | --- | --- | --- |
| D1 | Prisma 7.10.1 (`prisma`, `@prisma/client`, `@prisma/adapter-better-sqlite3`) and better-sqlite3 (D27); `prisma.config.ts`; the `prisma-client` generator writing to a gitignored folder, run before typecheck, test and dev; install scripts allowed by name only where something fails without them (`prisma` has a preinstall, `@prisma/engines` a postinstall that downloads the migration engine) | Leads 6 and 7: a frozen install with scripts blocked, `prisma generate`, and a query on Node 26.13.1 | planned |
| D2 | `DATABASE_FILE` setting (required, absolute path); the client with foreign keys on, WAL and a busy timeout, checked at startup; a missing or read-only folder stops the API; closed on shutdown; `/health` checks the database | The PRAGMAs read back as set; a bad path exits naming the setting | planned |
| D3 | Schema: Location, Department, DepartmentManager, Person, as the data model says (plus D9 and D10); the first migration committed; a test helper that migrates a fresh temporary database | `hrtId` is unique; a foreign key that points nowhere is refused; migrations apply to an empty file | planned |
| D4 | Setting table and a typed settings list, seeded from the environment with the same names at startup without overwriting an admin's value (AssetCheckout's pattern); first key `EMAIL_DOMAIN` for E | A restart keeps a changed value | planned |
| D5 | AuditEvent (`at`, `actor`, `action`, `entity`, `entityId`, `summary`, `details`) and one way to record it, inside the same transaction as the change | A change and its event commit or roll back together | planned |
| D6 | `db:migrate` and `db:new-migration` scripts; a schema drift check in `pnpm test` (the committed migrations must produce `schema.prisma`) | An unmigrated schema change fails the tests | planned |

Migrations run with `migrate deploy` before the server starts; F puts that in the container's start command and moves the `prisma` CLI into the image. Backups (nightly, 14 kept, D13) go in F's runbook.

For F, from D1: the Prisma CLI downloads its migration engine (checksummed, from Prisma's binary host) the first time a command needs it, so the image build must fetch it (run `prisma generate` there) and keep it, since the container's filesystem is read-only. Set `CHECKPOINT_DISABLE=1` in the container too, or `migrate deploy` contacts Prisma's update check on every start.

### E. HRT sync

Drafted 1 Dec; D8, D11, D12, D29 and D30 decided the same day. E1 to E5 can be built and tested against a stand-in HRT before the key exists. Checked against HRT `main` (`0eea941`, unchanged since the leads): all four routes accept `Authorization: Bearer <key>`. With an Admin key, `/api/employees` returns whole rows (with `notes`, `usi` and the like, which the client drops), `/api/departments` leaves out -1 and gives managers without their employee link, and `/api/users` gives each user's `employeeId` and `managedDepartments`. A key whose owner isn't an Admin gets a quietly partial employee list (their reporting line) and a cut-down user list, so the client must refuse those shapes.

| # | Commit | Proves | Status |
| --- | --- | --- | --- |
| E1 | Settings: `HRT_URL` and `HRT_API_KEY` (required; the key never logged or echoed); `STATE_TIME_ZONES`, a database setting whose default is the Australian states and territories, each zone checked as a real IANA zone; settings now fill all or nothing | A missing key exits naming it; an unknown zone in the map is refused | done `5027206` |
| E2 | HRT client: the four calls with the Bearer key and a timeout, one at a time and users first, stopping at the first failure; zod schemas that keep only the fields we use; a reason for people for a refused key (401), a non-admin key (403, or the non-admin shapes), the daily limit (429), a redirect (HRT_URL behind Caddy), HRT down or slow, and an answer that isn't what the sync expects; a stand-in HRT for tests | Against a stand-in HRT: each failure gives its reason, a non-admin key is refused before employees are asked for, dropped fields (`notes`, `usi`) never reach our code, and no error holds the key or anything HRT sent | done `14f6b7d` |
| E3 | The sync: HRT read first, outside any transaction; a plan worked out without the database (skipping -1, D30; time zone from state, unknown fails the whole sync, D12; preferred names falling back to legal; HRT's email rule; inactive when not returned or past `finishDate`; managers through users' employee links); then one transaction writing it by HRT id, never `emailOverride` or `backupPersonId`, with its audit event and `HRT_LAST_SYNC_SUCCEEDED_AT`; a failure's audit event after the rollback | The acceptance criteria for database and sync, against the stand-in HRT: first load, an idempotent second run, inactive not deleted, local fields survive, HRT failing or a failure while saving leaves the data intact with a failed event | done `6a4ea4d` |
| E4 | The derived-versus-HRT-login email counts (D11): `emailsCompared` and `emailsDiffering` in the sync's audit event and log line, and a sentence in its summary ("Derived emails match HRT logins for 41 of 43 people.") | Counts only; no login address is logged or stored | done `82d84f4` |
| E5 | Running it: one at a time; the schedule (D29: an hourly check runs a sync when the last success is 24 hours old or there's never been one, waiting 6 hours after a failed attempt); `POST /api/hrt-sync` (admins only, answers 202 at once, 409 while one runs) and `GET /api/hrt-sync` (any staff; the last run from the audit log, so it survives a restart) in the contract, with a new `conflict` error code; the audit event names who pressed "Sync now"; a failed sync's log line carries `alert: "hrt_sync_failed"` for the alert job; shutdown lets a running sync finish | Two quick presses run one sync and the second is told; a non-admin gets 403; a cross-origin POST is refused | done `a943fad` |
| E6 | Dashboard: a menu (People, Your account; picked by the address's `#`, no router yet) and the People page's sync panel: when HRT was last synced, the last run's summary and who started it, a banner when it failed, and "Sync now" for admins, which follows the sync until it finishes | Works through the dev proxy against the stand-in HRT: the status, Sync now as the admin (202), and a press from another site refused (403); the production build holds no dev values | done `492f945` |

Then with the real key (Luke): a first sync against HRT, lead 4 (states, location -1), and the 10-person email check (acceptance, lead 12).

### F. Containers and deployment

Drafted 1 Dec; D13 and D31 to D35 decided the same day (the backup location at F7). Collected along the way: the image builds the contract before the API and dashboard (B4, C6); the Prisma CLI downloads its migration engine on first use, so the build must fetch it and the image keep it (D1); `CHECKPOINT_DISABLE=1` at runtime (D1); the content security policy loosened for the dashboard, with `img-src 'self'` for the logo (C7); the port published on 127.0.0.1 with Caddy's secret as the real guarantee (D24); HRT's `trustedOrigins` (D22). Node 25 dropped Corepack, so the build installs pnpm itself. AssetCheckout's optional build secret for a TLS-inspecting firewall carries over, doing nothing when unset.

| # | Commit | Proves | Status |
| --- | --- | --- | --- |
| F1 | The API serves the built dashboard from `DASHBOARD_DIR` (optional; the image sets it, development leaves it to Vite): hashed assets cached for good, `index.html` never, the page for any path outside `/api` and `/health`; the dashboard's own content security policy (scripts `'self'` only; styles also inline, see the log); a 404 status from anywhere now maps to `not_found` | Assets and the page served with the right headers; `/api` and `/health` unchanged; an unknown `/api` path still a JSON 404; nothing outside the folder reachable | done `8c718a9` |
| F2a | The API's production build: `tsconfig.build.json` (the contract resolved to its built `dist/`, as at runtime; tests and their helpers left out) and a `build` script; the API's `typecheck` checks the build config too; the Prisma CLI moved to production dependencies (D35) | The built API runs with plain `node`, resolving the contract to `dist/`; no tests in `dist/` | done |
| F2b | The Dockerfile and `.dockerignore`: build stage, then a runtime stage with production dependencies only (`pnpm deploy --prod`), the contract and dashboard built, the Prisma engine baked in, a non-root user (D31); the optional firewall CA build secret | The image builds from a clean checkout; runs as non-root; Node 26.13.1; no dev dependencies, `.env`, `handover/` or tests inside | written, not committed: blocked on this machine's network (below) |
| F3 | Start-up: `migrate deploy` before the server starts (D35), with the baked engine and `CHECKPOINT_DISABLE=1`; works on a read-only root | An empty volume is migrated on first start, the second start has nothing to do; writing outside the volumes and `/tmp` fails | planned |
| F4 | `compose.yaml`: its own network, `127.0.0.1` port (D24, default 3020, changeable), read-only root, `tmpfs` `/tmp`, all capabilities dropped, `no-new-privileges`, healthcheck, restart policy, `json-file` log rotation, named volumes for data and backups, the env file (D33) | Acceptance (containers): non-root, read-only, healthy; logs rotate at the set size | planned |
| F5 | Nightly backups (D13): the API copies the database with SQLite's `VACUUM INTO` to the backup volume, keeping 14; an alert line when a backup fails; repeated 500s get an alert line too (D34) | A backup opens as a valid database; the fifteenth removes the oldest; a restore from one works | planned |
| F6 | CI: build the image and Trivy-scan it on pull requests and weekly; Dependabot for Docker and Compose (digests) | The workflow runs; a critical finding fails it | planned |
| F7 | The runbook: first deploy (DNS, the Caddy block and `caddy.env`, HRT's `trustedOrigins` (D22), the env file, `compose up`, checks), rotating the HRT key, a Node security release within 48 hours, restoring a backup, alert lines (D34), the D8 key limit | Followed on a clean machine, it gets to a healthy container | planned |

Then on the server (Luke's senior): the first deploy, and the acceptance checks that need it (through Caddy as admin and not, forged headers, CSRF on "Sync now", the port refused without Caddy's secret, the first real sync).

## Later briefs

1. Sites, kiosk buttons, questions and department contacts
2. Visitors and visits, device pairing and kiosk tokens, photos
3. Email notifications, claim links, away status and backup chains, reminders, end-of-day sign-out
4. Dashboard pages from the screen designs
5. Swift kiosk app (a spike can start alongside brief 1)
6. Evacuation list, retention and deletion, ZAP scan and go-live checklist

## Log

- 30 Nov 2026: handover moved to the repo root, `git init` done, brief 1 leads checked.
- 30 Nov 2026: toolchain updated (Node 26.13.1, pnpm 11.29.0); D1 to D7 settled; HRT sync to use Luke's admin key, daily; A1 committed.
- 30 Nov 2026: A2 committed. better-sqlite3 13.2.0 ships prebuilt binaries and has no install script, so `allowBuilds` may stay empty (confirm in D, and in the container in F). Corrected 1 Dec: Prisma's adapter wants better-sqlite3 12.x, which has an install script (D27).
- 30 Nov 2026: A3 committed. TypeScript stays on 6.0.3 because typescript-eslint supports below 6.1 only. Markdown is excluded from Prettier.
- 30 Nov 2026: A4 to A6 committed. Vitest 5.1.1. CI actions pinned by SHA. pnpm 11 runs `verifyDepsBeforeRun: install` by default, so `pnpm <script>` installs first if a manifest changed.
- 30 Nov 2026: A7 committed. Work package A complete locally.
- 30 Nov 2026: GitHub repo created (public, Luke's call); README updated to match.
- 1 Dec 2026: CI green on GitHub. github-actions Dependabot run fine (PR #1, tag-object pin fix); npm Dependabot run failed, log not yet read. No licence file yet (D14).
- 1 Dec 2026: PR #1 merged. npm Dependabot failure traced to Node 24 in the updater versus our 26.13.1 floor (D15). `ci-proof` branch made. D15 decided: `engines` floor lowered to 24.22.3. Dependabot alerts on. D16: Socket skipped, config removed.
- 1 Dec 2026: D17 to D19 settled. B1 committed: schemas named with zod's own `.meta({ id })`, so the API needs only zod; zod-to-openapi is a dev dependency of the contract, used only to write `openapi.json`.
- 1 Dec 2026: B2 committed. The drift check is a Vitest test comparing the committed `openapi.json` with the generated text; proven to fail on a changed schema and on a hand-edited file.
- 1 Dec 2026: B3 committed. Settings so far: `PORT`, `BODY_LIMIT_BYTES` (whole bytes, capped at 1 MiB, so an invalid limit string can't reach Express) and `LOG_LEVEL`, all with defaults. The "is required" path gets its first real test in C, with the first required setting.
- 1 Dec 2026: B4 committed. Express 5.3.0. Lead 10 proven: with our guard switched off, `inflate: false` alone still refuses gzip and Brotli JSON (415), and the tests fail with `inflate: true`. A guard also refuses any `Content-Encoding` and any non-JSON body, so nothing is ever decompressed. The contract is imported from source via a `development` export condition; the image build (F) must build the contract first. The Caddy block (C) must not route `/health`.
- 1 Dec 2026: B5 committed. JSON lines on stdout; the request id comes from AsyncLocalStorage, which survives Express 5.3.0's body parsing on Node 26 even for a body sent in pieces (tested both ways). One line per request (no query string, headers or body; `/health` at debug); a 500's cause and stack are logged, never sent. Uncaught errors log and exit. Under `pnpm dev`, a SIGTERM to tsx's launcher doesn't reach the server; production runs Node directly.
- 1 Dec 2026: B6 committed; work package B done. helmet 8.3.0 (no dependencies): CSP `default-src 'none'` for now (C loosens it for the dashboard), HSTS one year with subdomains, no framing, no referrer, same-origin resource and opener policies, `Cache-Control: no-store`. Tested on 200, 404, 500, 413 and 415, and no CORS headers are ever sent.
- 1 Dec 2026: Server item 1: Caddy 2.11.4 (has the forged-header fix) runs on the host under systemd, not in Docker, so C8 must settle how it reaches the API. D21 (CSRF: Sec-Fetch-Site, then Origin) and D22 (HRT's maintainer adds our origin at deploy) decided. C drafted; C1 committed: the first required settings, and a start with none set names all three and exits 1.
- 1 Dec 2026: D24 decided (127.0.0.1 port plus Caddy's secret header). C2 and C3 committed. Two B4 bugs found and fixed on the way: the contract build had been broken since declarations were turned on (CI never built it; now `pnpm typecheck` does), and the body guard refused an empty-bodied POST with no content type, which "Sync now" (E) would send.
- 1 Dec 2026: C4 committed. Routes now send through `sendValid`, which parses each response with its contract schema (extra fields dropped; a mismatch is a logged 500).
- 1 Dec 2026: D23 decided (Vite proxy adds the dev identity) and D24 corrected (the deployer may publish the port more widely; the required secret header is the guarantee). C6 committed: React 19.3.1, Primer React 38.47.0 (no ThemeProvider; `data-color-mode` on `<html>`), Vite 8.3.8 to match Vitest. Checked end to end: `/api/me` through the dev proxy, CSRF through the proxy, and a production build with no dev identity in it. The dashboard's production build resolves the contract to `dist/`, so F's image build must build the contract first.
- 1 Dec 2026: D25 decided (no KSB theme or logo in the repo; KSB's configuration on a production branch at the end). C7 committed: `ORGANISATION_NAME` (required) and `ORGANISATION_LOGO_FILE` (optional, an absolute path). The logo is read once at startup, its type taken from its bytes (PNG, JPEG, WebP or SVG, at most 512 KiB), and a bad file stops the API like a bad setting. It's served behind staff sign-in with a versioned URL and a long cache; the API's `default-src 'none'` policy stops an SVG running scripts. The header falls back to the name when there's no logo or it won't load. Checked end to end through the dev proxy.
- 1 Dec 2026: NextReception's hostname chosen (kept in the local notes; the repo uses `reception.example.org`). C8 split in two. C8a committed: `PROXY_SECRET`, sent by Caddy as `X-Proxy-Secret`, compared as SHA-256 digests in constant time and removed from the request once checked. Only `/health` is exempt, for Docker's check inside the container. A new critical cross-spawn advisory fails the audit (D26).
- 1 Dec 2026: D26 decided: the cross-spawn advisory is ignored by ID until its fix is 7 days old (6 Dec), when the ignore comes out.
- 1 Dec 2026: C8b committed; work package C done. The site block strips all four `X-User-*` headers itself inside a `route` (so before forward auth), hides `/health`, copies only email and name, and sets `X-Proxy-Secret` from Caddy's environment. `check.sh` runs it in caddy:2.11.4 (pinned by digest) with a Caddy stand-in for the SSO check: 12 checks pass, and a block without the strip lines fails 3 (a forged name gets through). Found on the way: forward auth sends the browser's Host header, and Caddy answers an unmatched host with an empty 200, which forward auth takes as signed in; the real SSO service must answer whatever the Host (worth confirming in the runbook, F).
- 1 Dec 2026: D commit map drafted. Found: Prisma's SQLite adapter depends on better-sqlite3 12.x, not the 13.2.0 tested for lead 7 (D27); `@prisma/engines` has a postinstall that downloads the migration engine. The brief's AuditEvent has a short summary that the data model lacks; the map follows the brief (the newer document).
- 1 Dec 2026: D9, D10 and D27 decided as recommended; D28 decided (exempt exactly `prisma@7.10.1` from the trust policy). D1 committed: Prisma 7.10.1 on better-sqlite3 13.2.0, proven by a test (query, write, rollback). Both Prisma install scripts denied: the CLI fetches its migration engine on first use, with a checksum. `@prisma/config` pins effect 3.20.0 (a high ReDoS advisory), so effect is forced to 3.22.5 (same major, attested, 12 days old). Prisma's update check is turned off in our scripts. A clean copy with an empty cache installs, typechecks, lints and passes all 189 tests.
- 1 Dec 2026: D2 committed. Prisma's adapter opens one plain better-sqlite3 connection and sets nothing, so the API sets foreign keys and WAL itself, passes the busy timeout as a driver option, and refuses to start unless all three read back. Checked by running it: a missing folder exits naming the setting, a file that isn't a database exits with a logged error, and SIGTERM closes the database before exiting. Found: nothing loads `apps/api/.env`, though `.env.example` says to copy it (a gap since B3; fix next).
- 1 Dec 2026: `.env` fix committed: `pnpm dev` starts tsx with Node's `--env-file-if-exists=.env`, and `prisma.config.ts` loads the same file with `process.loadEnvFile`. Both let a shell variable win; neither needs a dependency. Checked by running both against a test `.env`.
- 1 Dec 2026: D3 committed. Checked against HRT's code: department -1 is a wildcard meaning "any" (training requirements are keyed on department and location, with -1 matching all), so no employee should be in it and Person's department stays required. HRT uses location -1 the same way, so a location -1 row probably exists too; the brief only says to skip department -1. E should skip both, to be confirmed with lead 4. The tables refuse deletes rather than cascading, since HRT rows are never deleted.
- 1 Dec 2026: D4 committed. Unlike AssetCheckout, a bad or missing setting stops the API (listing every problem) instead of falling back with a warning, and descriptions live in code, not in a column. When the environment and the database disagree, the database wins and the API logs which setting it kept. Checked by running it: an unmigrated database, no `EMAIL_DOMAIN`, a first start and a restart with another value.
- 1 Dec 2026: D5 committed. `entityId` is text, so it holds a setting's key as well as a row id. Actions are a typed list, so a typo can't start a new kind; E's two (sync succeeded, sync failed) are the first. An event holds plain values only, like the logs.
- 1 Dec 2026: D6 committed; work package D done. Found: without `DATABASE_FILE`, Prisma 7's `migrate diff` prints nothing and exits 0, even from an empty schema, so a naive drift check always passes; ours sets it (Prisma then uses a shadow database in memory) and a second test proves the comparison really runs. Checked the whole loop with a throwaway column: the drift test failed giving the missing SQL, `db:new-migration` wrote it, the test passed, `db:migrate` applied it; then undone.
- 1 Dec 2026: E commit map drafted. HRT unchanged since the leads (`0eea941`). Found: a non-Admin key gets a quietly partial employee list, so the client must check the shapes; and location -1 almost certainly exists and isn't filtered by `/api/locations` (D30).
- 1 Dec 2026: D8, D11, D12, D29 and D30 decided as recommended. E1 committed. `STATE_TIME_ZONES` stores states in capitals and zones as Node's `Intl` spells them, so the same map is always the same text. `seedSettings` now writes nothing unless every setting is fine, so a failed start can't leave some filled in.
- 1 Dec 2026: E2 committed. The client asks for users first: a non-admin key shows there (no emails), so it's refused before `/api/employees` could return a quietly partial list. Departments without `managers` are refused the same way. A bad field is reported by its position, never its value.
- 1 Dec 2026: E3 committed. Two judgement calls, to confirm: a person whose department or location isn't synced (e.g. HRT's -1) is skipped and counted (`peopleSkipped`) rather than failing everyone's sync; a department whose parent isn't in HRT's list fails it. A finish date makes someone inactive once it has passed (strictly before the sync's start). Mutation-checked: making every row count as changed fails the idempotency tests, and committing before the failure point fails the rollback test.
- 1 Dec 2026: E4 committed. The comparison ignores case and surrounding spaces, and counts only people who have an HRT login and were synced.
- 1 Dec 2026: E5 committed. Added to D29: after a failed attempt the schedule waits 6 hours before retrying, so a lasting problem (bad key, unlisted state) doesn't spend the key's daily allowance. Vitest's hook timeout raised to 30 s and the three tests that run the Prisma CLI given 30 s, because the CLI can take several seconds when many test files start it at once (seen once, under load). Checked end to end: a startup sync, two quick presses (202 then 409), a non-admin (403), the status, and a clean shutdown.
- 1 Dec 2026: E6 committed; work package E built. The page itself wasn't seen in a browser (none in this session): the wording is unit-tested, and the API calls it makes were checked end to end through the dev proxy. Worth a look in a browser: `pnpm --filter @nextreception/dashboard dev`, then the People page.
- 1 Dec 2026: F commit map drafted. Checked base images: `node:26.13.1-trixie-slim`, `-bookworm-slim` and `-alpine` exist, and `gcr.io/distroless/nodejs26-debian13` runs Node 26.13.1 with OpenSSL 3, no shell, as root by default. AssetCheckout's image isn't hardened (shell, root build tools in the runtime, no read-only root or digest pin), so F follows the brief there and AssetCheckout for building on the server and the env file.
- 1 Dec 2026: D13 (backups) and D31 to D35 decided as recommended. F1 committed. The dashboard's policy allows inline styles (not scripts): Primer prefers constructable stylesheets, which the policy doesn't govern, but falls back to a `<style>` element, and its relative-time element puts one in its shadow DOM. Images allow `data:` for two SVG icons in Primer's CSS. Not yet seen in a browser: the first deploy (or `DASHBOARD_DIR` locally) should check the console for policy errors.
- 1 Dec 2026: F2a committed. `pnpm deploy --prod` gives about 340 MB of `node_modules`: the Prisma CLI (D35) brings Prisma Studio, pglite and React (about 110 MB), and `@prisma/client` ships query runtimes for every database (71 MB). F2b blocked: pulls from Docker Hub's CDN (and `mirror.gcr.io`) are reset partway through, reproducible with `curl` (exit 18 after 2.6 MB), while npm and gcr.io downloads work. Not a Dockerfile problem; retry later or on another network.
