FROM node:24-alpine AS builder
WORKDIR /app

COPY server/package.json server/package-lock.json* ./server/
RUN cd server && npm install

COPY src ./src
COPY server/src ./server/src
COPY server/tsconfig.json ./server/tsconfig.json

RUN cd server && npm run typecheck && npm run build && npm prune --omit=dev

FROM node:24-alpine
WORKDIR /app/server

ENV NODE_ENV=production
ENV PORT=3100
ENV HOST=0.0.0.0
ENV UMA_DB_PATH=/data/uma.db

COPY --from=builder /app/server/package.json ./
COPY --from=builder /app/server/node_modules ./node_modules
COPY --from=builder /app/server/dist ./dist

RUN mkdir -p /data

EXPOSE 3100
CMD ["node", "dist/server.mjs"]
