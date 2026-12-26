# syntax=docker/dockerfile:1

FROM node:22-bookworm-slim AS build
WORKDIR /src

COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/package.json
COPY apps/client/package.json apps/client/package.json
COPY apps/server/package.json apps/server/package.json
COPY tools/assets/package.json tools/assets/package.json

RUN npm ci

COPY packages packages
COPY apps apps

ARG BUILD_ID=prod
ENV VITE_BUILD_ID=${BUILD_ID}
RUN npm run typecheck && npm run build

# Minimal production dependencies for the bundled server (ws, three, three-mesh-bvh).
FROM node:22-bookworm-slim AS runtime-deps
WORKDIR /app
COPY --from=build /src/apps/server/package.json /tmp/server.pkg.json
RUN node -e 'const fs = require("node:fs"); const s = JSON.parse(fs.readFileSync("/tmp/server.pkg.json","utf8")); \
  const d = { ...s.dependencies }; delete d["@fragside/shared"]; \
  fs.writeFileSync("package.json", JSON.stringify({ name: "fragside-arena-runtime", private: true, type: "module", dependencies: d }, null, 2));' \
  && npm install --omit=dev --no-audit --no-fund && rm -f /tmp/server.pkg.json

FROM node:22-bookworm-slim AS runtime
WORKDIR /app

ARG BUILD_ID=prod
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=80 \
    STATIC_DIR=/app/public \
    BUILD_ID=${BUILD_ID}

COPY --from=runtime-deps /app/package.json ./package.json
COPY --from=runtime-deps /app/node_modules ./node_modules
COPY --from=build /src/apps/server/dist ./dist
COPY --from=build /src/apps/client/dist ./public

USER node
EXPOSE 80

HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 80) + '/healthz').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "dist/index.js"]
