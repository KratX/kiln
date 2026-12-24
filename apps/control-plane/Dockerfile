# syntax=docker/dockerfile:1.7
# Build from repository root:
#   docker build -f apps/control-plane/Dockerfile -t kiln-control-plane .

FROM node:22-alpine AS builder
WORKDIR /app

RUN corepack enable && corepack prepare pnpm@10.12.4 --activate

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml turbo.json tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/package.json
COPY apps/control-plane/package.json apps/control-plane/package.json

RUN pnpm install --frozen-lockfile --filter @kiln/control-plane...

COPY packages/shared packages/shared
COPY apps/control-plane apps/control-plane

RUN pnpm --filter @kiln/shared build \
 && pnpm --filter @kiln/control-plane build

# Prune devDependencies while keeping workspace links intact.
RUN pnpm --filter @kiln/control-plane... install --prod --frozen-lockfile --offline

FROM node:22-alpine AS runner
WORKDIR /app

ENV NODE_ENV=production
ENV HOST=0.0.0.0
ENV PORT=8080

COPY --from=builder --chown=node:node /app/package.json ./package.json
COPY --from=builder --chown=node:node /app/pnpm-workspace.yaml ./pnpm-workspace.yaml
COPY --from=builder --chown=node:node /app/node_modules ./node_modules
COPY --from=builder --chown=node:node /app/packages/shared/package.json ./packages/shared/package.json
COPY --from=builder --chown=node:node /app/packages/shared/dist ./packages/shared/dist
COPY --from=builder --chown=node:node /app/packages/shared/node_modules ./packages/shared/node_modules
COPY --from=builder --chown=node:node /app/apps/control-plane/package.json ./apps/control-plane/package.json
COPY --from=builder --chown=node:node /app/apps/control-plane/dist ./apps/control-plane/dist
COPY --from=builder --chown=node:node /app/apps/control-plane/node_modules ./apps/control-plane/node_modules

USER node
EXPOSE 8080

CMD ["node", "apps/control-plane/dist/index.js"]
