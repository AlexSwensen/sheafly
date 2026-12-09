# Both stages install from the single root package-lock.json, so they copy every
# workspace's package.json first (cached layer), then the source.

# --- Build the PWA client ---
FROM node:26-slim AS client
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/client/package.json apps/client/
COPY apps/server/package.json apps/server/
COPY packages/shared/package.json packages/shared/
COPY packages/db/package.json packages/db/
COPY packages/auth/package.json packages/auth/
RUN npm ci
COPY packages/shared packages/shared
COPY packages/db packages/db
COPY apps/client apps/client
RUN npm run build -w @sheafly/client

# --- Runtime: Node server (uses built-in node:sqlite, no native deps) ---
FROM node:26-alpine
ARG VERSION=dev
LABEL org.opencontainers.image.title="Sheafly" \
      org.opencontainers.image.version="${VERSION}"
ENV NODE_ENV=production \
    DATA_DIR=/data \
    STATIC_DIR=/app/apps/client/dist \
    PORT=3000
RUN apk add --no-cache su-exec openssl
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/client/package.json apps/client/
COPY apps/server/package.json apps/server/
COPY packages/shared/package.json packages/shared/
COPY packages/db/package.json packages/db/
COPY packages/auth/package.json packages/auth/
RUN npm ci --omit=dev -w @sheafly/server && npm cache clean --force
COPY apps/server/src apps/server/src
COPY packages/db packages/db
COPY packages/auth packages/auth
COPY --from=client /app/apps/client/dist apps/client/dist
COPY --chmod=755 docker-entrypoint.sh /usr/local/bin/notes-entrypoint
RUN mkdir -p /data && chown node:node /data
VOLUME /data
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=3s CMD node -e "const tls = process.env.HTTPS_ENABLED !== 'false'; const client = require(tls ? 'node:https' : 'node:http'); const options = { hostname: '127.0.0.1', port: process.env.PORT, path: '/api/health', ...(tls ? { ca: require('node:fs').readFileSync(require('node:path').join(process.env.DATA_DIR ?? 'data', 'tls-ca.crt')) } : {}) }; client.get(options, res => { res.resume(); if (res.statusCode !== 200) process.exitCode = 1; }).on('error', () => { process.exitCode = 1; });"
WORKDIR /app/apps/server
# Starts as root only to fix /data ownership, then runs as PUID:PGID (default 1000 = node).
ENTRYPOINT ["notes-entrypoint"]
CMD ["node", "--disable-warning=ExperimentalWarning", "src/index.ts"]
