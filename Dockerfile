# syntax=docker/dockerfile:1

# The web app comes from stikka-mqtt, built for serving at / in server mode.
# Full Debian image: it already has git, bash and the GNU find that
# stikka-mqtt's generate-fonts-index.sh needs (busybox find lacks -printf).
FROM node:22 AS web
ARG FRONTEND_REPO=https://github.com/stikka-factory/stikka-mqtt
ARG FRONTEND_REF=main
# Busts the cache when $FRONTEND_REF moves: ADD revalidates against the URL
# on every build, unlike RUN (cached on instruction text alone, regardless
# of what git clone actually fetches) -- without this, a cache hit here
# silently keeps serving whatever frontend commit was checked out the
# first time this layer ever built, forever.
ADD ${FRONTEND_REPO}/commits/${FRONTEND_REF}.atom /tmp/frontend-head.atom
WORKDIR /src
RUN git clone --depth 1 --branch "$FRONTEND_REF" "$FRONTEND_REPO" .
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
