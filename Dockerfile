FROM node:22-bookworm-slim AS build
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends git ca-certificates && rm -rf /var/lib/apt/lists/* && npm install --global pnpm@10.32.1
COPY . .
RUN pnpm --filter @workspace/api-server... --filter @workspace/boblost-admin... install --frozen-lockfile
RUN pnpm --filter @workspace/api-server build && pnpm --filter @workspace/boblost-admin build
ENV NODE_ENV=production PORT=8080
EXPOSE 8080
USER node
CMD ["node", "--enable-source-maps", "artifacts/api-server/dist/index.mjs"]
