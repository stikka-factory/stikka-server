# syntax=docker/dockerfile:1

# The web app's source lives in frontend/ (vendored from stikka-mqtt as a
# git subtree). Full Debian image: it already has bash and the GNU find
# that scripts/generate-fonts-index.sh needs (busybox find lacks -printf).
FROM node:22 AS web
WORKDIR /src
COPY scripts/generate-fonts-index.sh ./scripts/generate-fonts-index.sh
COPY frontend ./frontend
WORKDIR /src/frontend
RUN npm ci && BASE_PATH=/ npm run build

FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json tsconfig.build.json ./
COPY src ./src
RUN npm run build && npm prune --omit=dev

FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production DATA_DIR=/data WEB_ROOT=/app/public
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY --from=web /src/frontend/dist ./public
COPY package.json ./
COPY migrations ./migrations
RUN mkdir -p /data && chown node:node /data
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s CMD wget -qO- http://127.0.0.1:3000/api/health || exit 1
CMD ["node", "dist/index.js"]
