# NextReception roadmap

The working state of the project, kept up to date between Claude sessions. Read this first, then the current brief. Keep it short: what's done, what's next, what's waiting on a decision. Detail belongs in the briefs, the code and the pull requests.

No deployment-specific details here (staff names, sites, addresses, secrets). Those stay in the local `handover/` folder.

Last updated: 30 Nov 2026

## Now

- **Brief:** 1, scaffold, API skeleton, auth and HRT sync (`handover/briefs/01-scaffold-api-auth-hrt-sync.md`)
- **Step:** work package A done (A1 to A7, not pushed)
- **Next:** Luke creates the GitHub repo, pushes, and works through "After the first push" below. Then plan the work package B commits with Luke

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
| D14 | Repository visibility (the brief said private until the open-source release is approved) | Decided 30 Nov: public now, with no deployment data in it; licence (MIT or Apache-2.0) still to choose | Done 30 Nov |

Needs live access (Luke): lead 4 (state values), lead 5 (the live Caddy block), lead 12 (sample of real emails).

## Brief 1 commit map

Small commits, each tested before it's pushed. Luke pushes. Status: planned, done (with short hash) or dropped.

### A. Scaffold and supply chain

| # | Commit | Proves | Status |
| --- | --- | --- | --- |
| A1 | `.gitattributes` (`* text=auto eol=lf`) and the full `.gitignore` | `git ls-files --eol` shows `i/lf` | done `31fe95b` |
| A2 | Root `package.json` (private, `engines`, `devEngines` pnpm), `.nvmrc`, `pnpm-workspace.yaml` with the security settings, lockfile | A dependency published under 7 days ago fails the install; an unlisted build script fails | done `df6096e` |
| A3 | Shared TypeScript, lint and format config | `pnpm typecheck` and `pnpm lint` pass on an empty workspace | done `8fab605` |
| A4 | Package stubs: `packages/contract`, `apps/api`, `apps/dashboard`, plus `apps/kiosk-ios/README.md` | Workspace scripts run across all packages | done `08c5eef` |
| A5 | CI workflow: frozen install, typecheck, lint, format check, test, `pnpm audit --audit-level high`, and a check that every `package.json` uses exact versions (`saveExact` doesn't cover `pkg@range` adds) | A type error, failing test or `^` range fails CI | done `6e8aec6` (local; first GitHub run after push) |
| A6 | Dependabot (npm, Actions; Docker and Compose join in F) and Socket config | Config validates | done `d0f3839` |
| A7 | Root README with WSL setup; build, test and run commands in CLAUDE.md; commit `CLAUDE.md` and `ROADMAP.md`. Luke then creates the GitHub repo and pushes | A fresh clone builds from the README alone | done |

The OpenAPI drift check joins CI in B, and the image build and weekly Trivy job in F.

After the first push (Luke):
- [ ] CI passes on GitHub. The workflow was checked locally but hasn't run there yet; actionlint couldn't be run here
- [ ] Install the Socket GitHub App on the repo
- [ ] Turn on Dependabot alerts and security updates in the repo settings, and check the first Dependabot run handles pnpm 11
- [ ] Prove CI fails on a type error, a failing test and a `^` range, with a throwaway pull request

### B to F

Planned once A is done: B API skeleton and contract, C dashboard auth, D database, E HRT sync, F containers and runbook.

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
