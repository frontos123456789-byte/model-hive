# ModelHive API (Fastify) — long-lived container for Option A.
# The web SPA is deployed separately on Vercel; this image serves /api only.
# Agent search/fetch use cheerio (pure JS). The code tool uses QuickJS compiled
# to WASM (quickjs-emscripten), so this image needs no extra native packages.
# Python is not sandboxed here: Pyodide does not fit a 256MB machine.

FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/server/package.json apps/server/package.json
COPY apps/web/package.json apps/web/package.json
RUN npm ci --workspace @model-hive/server --include-workspace-root
COPY tsconfig.base.json ./
COPY apps/server apps/server
RUN npm run build -w @model-hive/server

FROM node:22-alpine AS runtime
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=8787 \
    DATA_DIR=/data \
    SERVE_WEB=false \
    SANDBOX_MODE=off
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/server/package.json apps/server/package.json
COPY apps/web/package.json apps/web/package.json
RUN npm ci --omit=dev --workspace @model-hive/server --include-workspace-root && npm cache clean --force
COPY --from=build /app/apps/server/dist apps/server/dist
RUN mkdir -p /data && chown -R node:node /data
USER node
EXPOSE 8787
VOLUME ["/data"]
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s CMD wget -qO- http://127.0.0.1:8787/api/health || exit 1
CMD ["node", "apps/server/dist/index.js"]
