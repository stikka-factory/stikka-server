#!/usr/bin/env bash
# Installs a systemd timer that runs scripts/update.sh every 5 minutes, so a
# new image from CI (every push to main) goes live on its own.
# Run once on the server, from the stikka-server checkout:
#   sudo scripts/install-auto-update.sh
# Remove again with:
#   sudo systemctl disable --now stikka-update.timer
#   sudo rm /etc/systemd/system/stikka-update.{service,timer} && sudo systemctl daemon-reload
set -euo pipefail
cd "$(dirname "$0")/.."
DIR=$PWD

if [ "$(id -u)" -ne 0 ]; then echo "Run with sudo." >&2; exit 1; fi
command -v docker >/dev/null || { echo "docker not found." >&2; exit 1; }
[ -f .env ] || { echo "No .env in $DIR: set up the server first (see README)." >&2; exit 1; }

cat > /etc/systemd/system/stikka-update.service <<UNIT
[Unit]
Description=Pull the latest stikka-server image and restart the app if it changed
Wants=docker.service
After=docker.service network-online.target

[Service]
Type=oneshot
WorkingDirectory=$DIR
ExecStart=$DIR/scripts/update.sh
UNIT

cat > /etc/systemd/system/stikka-update.timer <<UNIT
[Unit]
Description=Check for a new stikka-server image every 5 minutes

[Timer]
OnBootSec=2min
OnUnitActiveSec=5min
RandomizedDelaySec=30s

[Install]
WantedBy=timers.target
UNIT

chmod +x scripts/update.sh
systemctl daemon-reload
systemctl enable --now stikka-update.timer
echo "Installed. Next run: $(systemctl show stikka-update.timer -p NextElapseUSecRealtime --value)"
echo "Logs: journalctl -u stikka-update   Run now: sudo systemctl start stikka-update"
