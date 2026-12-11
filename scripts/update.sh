#!/usr/bin/env bash
# Pulls the latest app image and restarts the app only if it changed. Run by
# the stikka-update systemd timer (see scripts/install-auto-update.sh), or by
# hand. Caddy and Postgres are left alone. Output goes to the journal:
# journalctl -u stikka-update
set -euo pipefail
cd "$(dirname "$0")/.."

before=$(docker compose images -q app 2>/dev/null || true)
docker compose pull -q app
# Recreates the container only when the pulled image differs from the running one.
docker compose up -d app
after=$(docker compose images -q app)

if [ "$before" != "$after" ]; then
  echo "Updated app: ${before:-none} -> $after"
  # Old images pile up otherwise (one per deploy).
  docker image prune -f >/dev/null
else
  echo "App is up to date ($after)"
fi
