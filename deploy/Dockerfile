# The CRM service (src/).
# Build context is crm/ (the Railway service root directory): railway.json sets dockerfilePath to deploy/Dockerfile.

# Stage 1: fetch Litestream and verify its published SHA-256.
FROM node:24-bookworm-slim AS litestream
# 0.5.0 hangs silently restoring from Cloudflare R2; 0.5.6+ carries the R2 fixes.
ARG LITESTREAM_VERSION=0.5.17
ARG LITESTREAM_SHA256=cfb371176d164437ae869f8351cfde49bd1804ae71c61923f75c9cba9c9c006d
RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates curl \
  && rm -rf /var/lib/apt/lists/*
RUN curl -fsSL -o /tmp/litestream.tar.gz \
    "https://github.com/benbjohnson/litestream/releases/download/v${LITESTREAM_VERSION}/litestream-${LITESTREAM_VERSION}-linux-x86_64.tar.gz" \
  && echo "${LITESTREAM_SHA256}  /tmp/litestream.tar.gz" | sha256sum -c - \
  && tar -xzf /tmp/litestream.tar.gz -C /usr/local/bin litestream

# Stage 2: install, verify (a failing check fails the build), then drop dev dependencies.
FROM node:24-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run verify
RUN npm prune --omit=dev

# Stage 3: runtime image with only what the app needs.
FROM node:24-bookworm-slim
ENV NODE_ENV=production \
  CRM_HOST=0.0.0.0 \
  CRM_PORT=4410 \
  CRM_DB_PATH=/data/workspace.db
WORKDIR /app
COPY --from=litestream /usr/local/bin/litestream /usr/local/bin/litestream
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/package.json ./package.json
COPY --from=build /app/src ./src
COPY deploy/litestream.yml /etc/litestream.yml
COPY deploy/entrypoint.sh deploy/restore-drill.sh deploy/litestream-sidecar.sh deploy/backup.sh deploy/check-db.mjs /app/deploy/
RUN mkdir -p /data && chown node:node /data && chmod +x /app/deploy/*.sh
# No USER line on purpose: the entrypoint starts as root only to chown the Railway volume,
# then drops to the non-root "node" user with setpriv before anything else runs.
EXPOSE 4410
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.CRM_PORT||4410)+'/healthz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
ENTRYPOINT ["/app/deploy/entrypoint.sh"]
