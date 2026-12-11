# ==============================================================================
# Engram MCP — Multi-Stage Production Dockerfile (ARM64 Graviton + x86_64)
# ==============================================================================
FROM oven/bun:1.2-alpine AS builder
WORKDIR /app

COPY package.json tsconfig.base.json ./
COPY packages/kernel/package.json packages/kernel/
COPY packages/db/package.json packages/db/
COPY packages/server/package.json packages/server/
COPY packages/dashboard/package.json packages/dashboard/
COPY packages/adapters/package.json packages/adapters/

RUN bun install --frozen-lockfile || bun install

COPY packages/ packages/

RUN bun run --cwd packages/dashboard build

# ==============================================================================
# Runtime Stage — Minimal Bun Alpine image (non-root user)
# ==============================================================================
FROM oven/bun:1.2-alpine AS runtime
WORKDIR /app

RUN addgroup -S cortex && adduser -S cortex -G cortex

COPY --from=builder /app/package.json /app/tsconfig.base.json ./
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/packages/kernel ./packages/kernel
COPY --from=builder /app/packages/db ./packages/db
COPY --from=builder /app/packages/server ./packages/server
COPY --from=builder /app/packages/adapters ./packages/adapters
COPY --from=builder /app/packages/dashboard/dist ./packages/server/public

RUN mkdir -p /app/.vault-work && chown -R cortex:cortex /app

USER cortex

ENV NODE_ENV=production
ENV PORT=8787
ENV HOST=0.0.0.0

EXPOSE 8787

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -qO- http://127.0.0.1:8787/health || exit 1

CMD ["bun", "run", "packages/server/src/index.ts"]
