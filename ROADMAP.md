# NextReception roadmap

The working state of the project, kept up to date between Claude sessions. Read this first, then the current brief. Keep it short: what's done, what's next, what's waiting on a decision. Detail belongs in the briefs, the code and the pull requests.

No deployment-specific details here (staff names, sites, addresses, secrets). Those stay in the local `handover/` folder.

Last updated: 1 Dec 2026

## Now

- **Brief:** 1, scaffold, API skeleton, auth and HRT sync (`handover/briefs/01-scaffold-api-auth-hrt-sync.md`)
- **Step:** work packages A and B done and pushed
- **Next:** work package C done (C1 to C8b); D (database) next, its commit map to draft

## Waiting on Luke

| # | Decision or input | Proposed default | Status |
| --- | --- | --- | --- |
| D1 | Toolchain in WSL | Node 26.13.1 via nvm (now the nvm default), pnpm 11.29.0 global on it | Done 30 Nov |
| D2 | pnpm 11 (brief) or 12 (now current) | pnpm 11.29.0, as the brief says; revisit in a later brief | Done 30 Nov (default) |
| D3 | Prisma 7.10.1 stable or 8 RC | 7.10.1 | Done 30 Nov (default) |
| D4 | TypeScript 6.0.x (matches AssetCheckout) or 7.0.x | 6.0.3 unless lint tooling is confirmed on 7 | Done 30 Nov (default) |
| D5 | OpenAPI generator | `@asteasolutions/zod-to-openapi` 9.1.0, output 3.1.0 | Done 30 Nov (default) |
| D6 | Test runner and linter | Vitest, ESLint with typescript-eslint | Done 30 Nov (default) |
| D7 | HRT access | Decided 30 Nov: a key from Luke's admin account, HRT's existing endpoints, no HRT changes. Four calls per sync: `/api/locations`, `/api/departments`, `/api/employees?activeOnly=true`, `/api/users` (managers come from each user's `managedDepartments` and `employeeId`) | Done 30 Nov |
| D8 | HRT key rate limit (better-auth default 10 a day) | Four calls per sync fits one daily sync plus one "Sync now". Lifting the limit on the key's row is optional | Open |
| D9 | Time zone: brief E.4 puts it on Location, the data model on Site | Validate the state at sync, store the zone on Site in a later brief | Open |
| D10 | Person has no mobile; the Evacuation screen needs one | Add `mobile String?` to Person | Open |
| D11 | Use HRT's real User emails where known | Derived email plus overrides, as designed; real emails as a later option | Open |
| D12 | Bad state on one location: fail that location or the whole sync? | Fail the whole sync (one transaction) | Open |
| D13 | Sync frequency: decided 30 Nov, once a day plus "Sync now" (the brief said hourly). Remaining section 8 defaults: admin list from env, dashboard served by the API, nightly backups with 14 kept, one email domain | As in the brief | Open |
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
| D14 | Repository visibility (the brief said private until the open-source release is approved) | Decided 30 Nov: public now, with no deployment data in it; licence (MIT or Apache-2.0) still to choose | Done 30 Nov |

Needs live access (Luke): lead 4 (state values), lead 5 (the live Caddy block: Luke gathering Caddy version, config, networks, TLS and hostname from the server), lead 12 (sample of real emails).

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

### D to F

Planned once C is done: D database, E HRT sync, F containers and runbook.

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
- 30 Nov 2026: A2 committed. better-sqlite3 13.2.0 ships prebuilt binaries and has no install script, so `allowBuilds` may stay empty (confirm in D, and in the container in F).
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
