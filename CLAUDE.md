# NextReception

NextReception is an open-source visitor sign-in system for reception iPads. Visitors sign in on a native SwiftUI kiosk; staff configure it and see who is on site in a web dashboard; hosts are emailed when their visitor arrives and can claim them. It runs alongside HRT (the source of people, departments and locations) behind Caddy forward auth (identity), and nothing in it faces the internet.

## Repo layout

- `apps/api`: Node, TypeScript, Express, Prisma on SQLite
- `apps/dashboard`: React, Vite, Primer (`@primer/react`, `@primer/primitives`, Octicons)
- `packages/contract`: zod schemas for every request and response; generates the committed `openapi.json`
- `apps/kiosk-ios`: the Xcode project, built on the Mac; its Swift client is generated from `openapi.json`

## Commands

Run from the repo root, on Node 26.13.1+ and pnpm 11.29.0. Setup steps are in `README.md`.

- `pnpm install --frozen-lockfile`: install exactly what the lockfile records
- `pnpm typecheck`: root config plus every package (`tsc` per package)
- `pnpm lint`: ESLint across the workspace, zero warnings allowed
- `pnpm format` / `pnpm format:check`: Prettier (Markdown is excluded)
- `pnpm test`: Vitest across every package
- `pnpm check:versions`: fails on any `^` or `~` in a `package.json`
- `pnpm audit --audit-level high`: as CI runs it
- `pnpm --filter @nextreception/api dev`: run the API with tsx, restarting on changes
- `pnpm --filter @nextreception/dashboard dev`: the dashboard on port 5173; its proxy signs you in as `DEV_SIGNED_IN_EMAIL` from `apps/dashboard/.env.local` (the API has no dev sign-in of its own)
- `pnpm --filter @nextreception/api db:new-migration <name>`: after changing `schema.prisma`, write the matching migration (it opens no database), read it and commit it; `pnpm test` fails until you do
- `pnpm --filter @nextreception/api db:migrate`: apply the migrations to the database in `DATABASE_FILE`
- `pnpm openapi`: regenerate `packages/contract/openapi.json` after changing a schema, and commit it (`pnpm test` fails until you do)

Run the whole set before each commit: `pnpm typecheck && pnpm lint && pnpm format:check && pnpm test && pnpm check:versions`.

Gotchas:

- The editor's shell may still have an older Node first on `PATH`. If `node -v` isn't 26.13.1+, run `nvm use` or prefix `PATH="$HOME/.nvm/versions/node/v26.13.1/bin:$PATH"`. The `engines` floor is 24.22.3 (so Dependabot can run), so pnpm won't catch Node 24 for you; develop on 26.13.1.
- pnpm 11 installs before running a script if a `package.json` changed (`verifyDepsBeforeRun`).
- `pnpm add pkg@1` or `pkg@^1` saves a range; add without a version, or with an exact one.
- A dependency under 7 days old fails with `ERR_PNPM_NO_MATURE_MATCHING_VERSION`; one with an install script fails with `ERR_PNPM_IGNORED_BUILDS` unless named in `allowBuilds`.
- Workspace packages export their TypeScript source under a `development` condition, which `tsc`, Vitest and `pnpm dev` (tsx) use; plain `node` gets the built `dist/`, so it needs the package built first.
- Vitest doesn't type-check: a green `pnpm test` can still hide a type error, so always run `pnpm typecheck` too.
- esbuild (under tsx) is in `allowBuilds` as `false`: its install script is refused by name and it works without it.
- Log through the API's `logger.ts`, never `console`: plain named values only (no objects, bodies or headers), and never the HRT key, mobile numbers or anything a visitor types.
- The `prisma` CLI package's npm `latest` tag points at a Prisma 8 RC; always pin Prisma packages exactly.
- Prisma's client is generated into `apps/api/src/generated/` (gitignored). `pnpm install`, `pnpm typecheck` and the API's `dev` regenerate it; after editing `schema.prisma`, run `pnpm --filter @nextreception/api db:generate` before lint or tests. Run the CLI with `CHECKPOINT_DISABLE=1` (the scripts do), or it phones Prisma's update check.
- Create migrations with `db:new-migration`, not `prisma migrate dev`, which can offer to reset your database. `prisma migrate diff` needs `DATABASE_FILE` set even though it never opens it; without it, Prisma 7 prints nothing and exits 0, as if nothing differed.
- `prisma@7.10.1` is let through the trust policy by exact version (D28), and `better-sqlite3` and `effect` are forced by `overrides` in `pnpm-workspace.yaml`. Read the comments there before changing any Prisma version.

## How work arrives

Start each session by reading `ROADMAP.md`: it says where the project is, the commit map for the current brief, and what's waiting on Luke. Update it whenever a commit lands, a decision is made or the next step changes.

Work comes as handover briefs in `handover/briefs/`, one at a time. Each says what and why, the constraints, acceptance criteria, leads to verify, and decisions that need Luke. Read the current brief and the documents it lists before starting.

`handover/` is local only and gitignored: it holds KSB-internal planning material. Never commit it, and never copy staff names, KSB data, addresses or secrets into code, fixtures, tests, docs or screenshots. Seed and test data are invented.

## How Luke wants to work

- Methodical and incremental: small commits, each tested before it's pushed.
- Ask before any architectural decision, and before any decision a brief lists as Luke's. Propose options with trade-offs; don't pick silently.
- Verify the brief's leads before building on them, and report what you found in the pull request.
- When showing a changed file in chat, show the whole file rather than a diff.
- If documents disagree, the newest wins (current brief, then data model, then architecture), but stop and say so.
- If you are going to make commits yourself, do not add a co-author, only use Lukes git credentials to sign commits; Leave the pushes to Luke.

## Non-negotiables

- pnpm with install scripts blocked except named native modules, a 7-day release-age delay, a frozen lockfile and exact versions.
- `inflate: false` on body parsers. Caddy terminates TLS and HTTP/2; Node only speaks plain HTTP/1.1 behind it.
- Containers run non-root with a read-only root filesystem; base images are pinned by digest.
- Nothing deployment-specific is hard-coded: organisation name, logo, email domain and rule, identity header name, admins and time zone map are configuration.
- Text files use LF line endings (`.gitattributes`).
- UI copy uses plain words, sentence case and Australian spelling (see the design system).
