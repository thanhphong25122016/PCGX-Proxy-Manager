# Stage 1: Build Node core & React UI
FROM node:22-slim AS builder
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts

COPY tsconfig*.json vite.config.ts vitest.config.ts ./
COPY src ./src
RUN npm run build

# Stage 2: Minimal production Web Mode image (excludes Electron & devDependencies)
FROM node:22-slim AS runner
WORKDIR /app
ENV NODE_ENV=production
ENV HOST=0.0.0.0
ENV PORT=3845
ENV PCGX_DB_PATH=/app/data/pcgx-proxies.sqlite

COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts

COPY --from=builder /app/dist ./dist
RUN mkdir -p /app/data

EXPOSE 3845
VOLUME ["/app/data"]

CMD ["node", "dist/server/cli.js"]
