# NextReception's image (decisions D31, D35). Built on the server from a git
# checkout (D32):
#
#   docker compose build
#
# Behind a TLS-inspecting firewall, pass its root CA as the optional
# `extra_ca` build secret (see compose.override.example.yaml). Without it,
# nothing changes. Every step that downloads mounts it, because a secret
# isn't part of a step's cache key.

# Build: Node 26.14.0 on Debian 13, pinned by digest (Dependabot updates it).
FROM node:26.14.0-trixie-slim@sha256:0266f6c9d930c7e62881a56f737231ea23fc02b0e96703da0784a09032f71389 AS build
SHELL ["/bin/sh", "-eu", "-c"]
# Node 25 dropped Corepack, so pnpm comes from npm, at the version the
# workspace names.
RUN --mount=type=secret,id=extra_ca,required=false \
    if [ -s /run/secrets/extra_ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/extra_ca; fi; \
    npm install --global --ignore-scripts pnpm@11.29.0
WORKDIR /repo
ENV CHECKPOINT_DISABLE=1 XDG_CACHE_HOME=/repo/.cache

# Dependencies first, so they're cached until a manifest or the lockfile
# changes. Install scripts stay off: the workspace's settings refuse them
# anyway, and the Prisma client is generated below, with its schema.
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml ./
COPY packages/contract/package.json packages/contract/
COPY apps/api/package.json apps/api/
COPY apps/dashboard/package.json apps/dashboard/
RUN --mount=type=secret,id=extra_ca,required=false \
    if [ -s /run/secrets/extra_ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/extra_ca; fi; \
    pnpm install --frozen-lockfile --ignore-scripts

# Build the contract first: the API and the dashboard import its dist/.
COPY tsconfig.base.json ./
COPY packages/contract packages/contract
COPY apps/api apps/api
COPY apps/dashboard apps/dashboard
RUN pnpm --filter @nextreception/contract run build
# Generating the Prisma client also downloads Prisma's migration engine
# (checksummed) into the cache; it's kept for the runtime image.
RUN --mount=type=secret,id=extra_ca,required=false \
    if [ -s /run/secrets/extra_ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/extra_ca; fi; \
    pnpm --filter @nextreception/api run build
RUN pnpm --filter @nextreception/dashboard run build

# The API with production dependencies only (the Prisma CLI included, for
# migrations at start, D35), then the built files beside it. Not --legacy:
# that resolves afresh from the registry, while this derives the deploy's
# lockfile from the workspace's and checks it against the supply-chain
# policies, which reads the registry.
RUN --mount=type=secret,id=extra_ca,required=false \
    if [ -s /run/secrets/extra_ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/extra_ca; fi; \
    pnpm --filter @nextreception/api deploy --prod --ignore-scripts /deploy
RUN mkdir -p /app/engines /data /backups /files \
 && cp -r /deploy/node_modules /deploy/package.json /app/ \
 && cp -r apps/api/dist apps/api/prisma apps/api/prisma.config.ts /app/ \
 && cp -r apps/dashboard/dist /app/dashboard \
 && cp "$(find .cache/prisma -type f -name schema-engine | head -n 1)" /app/engines/schema-engine \
 && chmod 0555 /app/engines/schema-engine

# Runtime: distroless Node 26 on Debian 13 (Node, glibc and OpenSSL; no
# shell, no package manager), pinned by digest. The tag is there for
# Dependabot, which only updates a digest that has one.
FROM gcr.io/distroless/nodejs26-debian13:latest@sha256:f85ef9442fcc1358b379e2dd37e1514e08f02cf3df92bb3f87be946c05507b0b
WORKDIR /app
# Owned by root and not writable by the app; the root filesystem is
# read-only anyway (compose.yaml).
COPY --from=build /app /app
# The volumes' mount points, owned by the app's user: Docker gives a new,
# empty named volume the ownership of the folder it's mounted on, so the
# first start can create the database there (and backups and photos
# theirs). Mode 700: the photos in /files are for the API's user alone.
COPY --from=build --chown=65532:65532 /data /data
COPY --from=build --chown=65532:65532 /backups /backups
COPY --from=build --chown=65532:65532 --chmod=700 /files /files
ENV NODE_ENV=production \
    PORT=3000 \
    DASHBOARD_DIR=/app/dashboard \
    FILES_DIR=/files \
    CHECKPOINT_DISABLE=1 \
    PRISMA_SCHEMA_ENGINE_BINARY=/app/engines/schema-engine
# Distroless's unprivileged user.
USER 65532:65532
EXPOSE 3000
# The image's entrypoint is node. start.js applies any new migrations to the
# database (D35), then starts the API.
CMD ["dist/start.js"]
