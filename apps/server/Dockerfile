FROM node:22-slim AS builder
WORKDIR /app

COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/core/package.json packages/core/
COPY packages/ui/package.json packages/ui/
COPY apps/desktop/package.json apps/desktop/
COPY apps/mobile/package.json apps/mobile/
COPY apps/extension/package.json apps/extension/
COPY apps/web/package.json apps/web/
COPY apps/server/package.json apps/server/

RUN npm ci --ignore-scripts

COPY packages/ packages/
COPY apps/desktop/src/ apps/desktop/src/
COPY apps/desktop/tsconfig.json apps/desktop/
COPY apps/web/ apps/web/
COPY apps/server/ apps/server/

RUN npm run build -w @flax/web && npm run build -w @flax/server

FROM node:22-slim
WORKDIR /app
ENV NODE_ENV=production
ENV FLAX_HOST=0.0.0.0
ENV FLAX_PORT=3210
ENV FLAX_DATA_DIR=/data
ENV FLAX_WEB_DIST=/app/apps/web/dist

COPY package.json package-lock.json ./
COPY packages/core/package.json packages/core/
COPY packages/ui/package.json packages/ui/
COPY apps/desktop/package.json apps/desktop/
COPY apps/mobile/package.json apps/mobile/
COPY apps/extension/package.json apps/extension/
COPY apps/web/package.json apps/web/
COPY apps/server/package.json apps/server/

RUN npm ci --omit=dev --ignore-scripts

COPY --from=builder /app/apps/server/dist /app/apps/server/dist
COPY --from=builder /app/apps/web/dist /app/apps/web/dist

VOLUME ["/data"]
EXPOSE 3210

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.FLAX_PORT||3210)+'/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "/app/apps/server/dist/index.js"]
