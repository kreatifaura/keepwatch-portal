# syntax=docker/dockerfile:1
# Both stages are pinned to the multi-architecture index digest of
# node:24-bookworm-slim (looked up 2026-11-23). To update: run
# `docker buildx imagetools inspect node:24-bookworm-slim` and replace the
# digest in both FROM lines in the same change.
FROM node:24-bookworm-slim@sha256:dc26ae92c9fb15cf6b1d63e20f0944b2efe0f115b20e00be48fb23fceb061c54 AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
RUN npm run build && npm test

FROM node:24-bookworm-slim@sha256:dc26ae92c9fb15cf6b1d63e20f0944b2efe0f115b20e00be48fb23fceb061c54
ENV NODE_ENV=production \
    WEB_DIR=/app/web \
    DATA_DIR=/data \
    UI_PORT=3000 \
    TAILNET_PORT=3002 \
    INGEST_PORT=3001
WORKDIR /app
COPY --from=build /app/dist/server.mjs ./server.mjs
COPY --from=build /app/dist/web ./web
RUN mkdir -p /data && chown node:node /data
USER node
EXPOSE 3000 3001 3002
VOLUME ["/data"]
HEALTHCHECK --interval=30s --timeout=5s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3000/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "--disable-warning=ExperimentalWarning", "server.mjs"]
