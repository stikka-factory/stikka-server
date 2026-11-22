#!/usr/bin/env bash
# Local preview: builds the web app, starts a throwaway Postgres (in
# .preview/, port 5433 -- the same one the tests use) and serves everything
# on http://localhost:3000. Admin password: preview-admin-password.
# Needs node and postgres (nix develop provides both). Stop with Ctrl-C.
set -euo pipefail
cd "$(dirname "$0")/.."

PGDIR=.preview/pg
PGPORT=${PGPORT:-5433}
PORT=${PORT:-3000}

[ -d node_modules ] || npm ci
[ -d frontend/node_modules ] || (cd frontend && npm ci)

echo "› building the web app"
(cd frontend && BASE_PATH=/ npx vite build --outDir dist-preview --emptyOutDir)

if [ ! -d "$PGDIR" ]; then
  echo "› creating the Postgres cluster"
  mkdir -p .preview
  initdb -D "$PGDIR" -U stikka --auth=trust >/dev/null
fi
if ! pg_ctl -D "$PGDIR" status >/dev/null 2>&1; then
  pg_ctl -D "$PGDIR" -o "-p $PGPORT -k $PWD/.preview -c listen_addresses=127.0.0.1" -l .preview/pg.log -w start >/dev/null
fi
trap 'pg_ctl -D "$PGDIR" stop >/dev/null 2>&1 || true' EXIT
createdb -h 127.0.0.1 -p "$PGPORT" -U stikka stikka_preview 2>/dev/null || true
createdb -h 127.0.0.1 -p "$PGPORT" -U stikka stikka_test 2>/dev/null || true

echo "› http://localhost:$PORT"
DATABASE_URL="postgres://stikka@127.0.0.1:$PGPORT/stikka_preview" \
ADMIN_TOKEN=preview-admin-password \
PUBLIC_URL="http://localhost:$PORT" \
PORT="$PORT" HOST=127.0.0.1 DATA_DIR=.preview/data \
WEB_ROOT=frontend/dist-preview \
  npx tsx src/index.ts
