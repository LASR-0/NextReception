# NextReception

A visitor sign-in system for reception iPads. Visitors sign in on a native SwiftUI kiosk. Staff configure it and see who is on site in a web dashboard. Hosts are emailed when their visitor arrives and can claim them, so only one person walks down.

It runs on an internal network alongside two services it depends on:

- **[NextHRT](https://github.com/WhatTheShuck/NextHRT)**, the source of people, departments and locations.
- **A reverse proxy with forward authentication** (Caddy in the reference setup), which signs staff in and tells the app who they are.

Nothing in it faces the internet.

> **Status:** early development. No licence has been chosen yet.

## Repository layout

| Path | What it is |
| --- | --- |
| `apps/api` | The API server: Node, TypeScript, Express, Prisma on SQLite |
| `apps/dashboard` | The staff dashboard: React, Vite and GitHub's Primer design system |
| `packages/contract` | Zod schemas for every request and response, and the `openapi.json` generated from them |
| `apps/kiosk-ios` | The iPad app, built in Xcode on a Mac (see its [README](apps/kiosk-ios/README.md)) |
| `deploy` | The [runbook](deploy/runbook.md) for deploying and running it, and the Caddy site block |

## Requirements

- **Node 26.14.0** (the version in `.nvmrc`, which CI and the containers use). The install refuses anything older than Node 24.22.3; that lower floor is only so Dependabot, which runs on Node 24, can update dependencies.
- **pnpm 11.29.0** (pinned in `package.json`).
- **Linux, macOS or WSL2.** On Windows, develop inside WSL2, not in plain Windows, so native modules build the same way they do in CI and the containers.

## Setting up

These steps are for WSL2 on Windows. On Linux or macOS, start at step 2.

1. **Install WSL2 with Ubuntu** from an administrator PowerShell, then restart if asked:

   ```powershell
   wsl --install -d Ubuntu
   ```

   Do everything from here on in the Ubuntu terminal. Keep the repository in the Linux file system (for example `~/projects`), not under `/mnt/c`: it is much faster, and it avoids Windows line endings and permissions.

2. **Install Node with nvm.** Follow the install steps in the [nvm README](https://github.com/nvm-sh/nvm#installing-and-updating), open a new terminal, then:

   ```sh
   nvm install 26.14.0
   nvm alias default 26.14.0
   ```

3. **Install pnpm:**

   ```sh
   npm install -g pnpm@11.29.0
   ```

4. **Clone and install:**

   ```sh
   git clone <repository-url> nextreception
   cd nextreception
   nvm use
   pnpm install --frozen-lockfile
   ```

5. **Check that everything works:**

   ```sh
   pnpm typecheck && pnpm lint && pnpm format:check && pnpm test
   ```

If your editor runs on Windows (VS Code with the WSL extension, for example), open the folder from inside WSL so its terminals use the Linux Node. If a terminal still finds an older Node, run `nvm use` or restart the editor.

## Deploying

NextReception runs as one Docker container, built from this repository on the server, behind Caddy. The [runbook](deploy/runbook.md) covers the first deploy, updates, backups and restoring one, rotating secrets, and Node security releases.

## Commands

Run these from the repository root.

| Command | What it does |
| --- | --- |
| `pnpm install --frozen-lockfile` | Installs exactly what the lockfile records |
| `pnpm typecheck` | Type-checks the root config and every package |
| `pnpm lint` | ESLint across the workspace; any warning fails |
| `pnpm format` | Formats code with Prettier |
| `pnpm format:check` | Fails if any file isn't formatted |
| `pnpm test` | Runs every package's tests with Vitest |
| `pnpm check:versions` | Fails if any `package.json` uses a version range |
| `pnpm --filter @nextreception/api dev` | Runs the API on port 3000 (or `PORT`), restarting on changes. It reads its settings from `apps/api/.env`: copy `apps/api/.env.example` and fill it in. The Prisma CLI reads the same file. A variable set in your shell wins over the file |
| `pnpm --filter @nextreception/dashboard dev` | Runs the dashboard on http://localhost:5173, forwarding `/api` to the local API and signing you in as the person in `apps/dashboard/.env.local` (see its `.env.example`). Set the API's `PUBLIC_ORIGIN` to `http://localhost:5173`, and `DEV_PROXY_SECRET` to the API's `PROXY_SECRET`. The header shows the API's `ORGANISATION_NAME`, or its logo if `ORGANISATION_LOGO_FILE` is set, and the colours are Primer's unless `ORGANISATION_THEME_FILE` is set |
| `deploy/caddy/test/check.sh` | Checks the Caddy site block (`deploy/caddy/nextreception.caddy`) against a real Caddy in Docker and the real API: forged identity headers never reach the API, the API refuses requests that skip Caddy, and the live updates stream comes through unbuffered. Needs Docker; CI runs it after the tests |
| `pnpm --filter @nextreception/api db:generate` | Regenerates the Prisma client (in `apps/api/src/generated/`, not committed) after a change to `apps/api/prisma/schema.prisma`. `pnpm install` and the API's `typecheck` and `dev` scripts run it too |
| `pnpm --filter @nextreception/api db:new-migration <name>` | After changing `schema.prisma`: writes the SQL that brings the migrations up to it into a new folder under `apps/api/prisma/migrations/`, without opening any database. Read it and commit it; `pnpm test` fails until a migration matches the schema |
| `pnpm --filter @nextreception/api db:migrate` | Applies the committed migrations to the database in `DATABASE_FILE` (from `apps/api/.env`). The API won't start on a database that's missing them. The container needs no such step: it applies new migrations itself each time it starts |
| `pnpm openapi` | Regenerates `packages/contract/openapi.json` from the zod schemas; commit the result. `pnpm test` fails while the committed file is out of date |

CI runs the checks on every pull request, plus `pnpm audit`.

## Adding a dependency

The workspace is locked down against supply-chain attacks, so a few things behave differently from a default pnpm setup:

- **Versions are exact.** Add a package without a version (`pnpm --filter @nextreception/api add express`) and pnpm saves an exact version. Don't write `^` or `~`; CI rejects them.
- **New releases wait a week.** A version published less than 7 days ago fails the install with `ERR_PNPM_NO_MATURE_MATCHING_VERSION`. Without a version, pnpm picks the newest version that is old enough. An urgent security fix can be let through by name with `minimumReleaseAgeExclude` in `pnpm-workspace.yaml`.
- **Install scripts don't run.** A package with an install script fails the install with `ERR_PNPM_IGNORED_BUILDS`. If it really needs its script, add it to `allowBuilds` in `pnpm-workspace.yaml`, with a comment saying why.

Dependency updates arrive as Dependabot pull requests. Each one is reviewed and never merged automatically.

## Line endings

Every text file is stored with LF line endings (see `.gitattributes`), whatever platform it was committed from. CI checks this. Swift, Xcode project files and shell scripts break with CRLF.

## Licence

To be decided. Until a licence is added, the code is visible here but no permission to reuse it is granted.
