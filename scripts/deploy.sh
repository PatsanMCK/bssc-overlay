#!/usr/bin/env bash
set -euo pipefail

HOST="${DEPLOY_HOST:-patsan-vps}"
REMOTE_DIR="${DEPLOY_DIR:-/opt/bssc-overlay}"
SERVICE="${DEPLOY_SERVICE:-bssc-overlay}"
OWNER="${DEPLOY_OWNER:-bssc:bssc}"

if [[ "${SKIP_CHECKS:-0}" != "1" ]]; then
	npm run check
	npm test
fi

npm run build

# Record remote lockfile hash before syncing so we only run `npm ci` when deps change
PREV_LOCK_HASH="$(ssh "$HOST" "sha256sum '$REMOTE_DIR/package-lock.json' 2>/dev/null | awk '{print \$1}'" || true)"

RSYNC_OPTS=(-az --chown="$OWNER" --human-readable)

# Sync code, production build, tests, and scripts (exact mirror via --delete)
rsync "${RSYNC_OPTS[@]}" --delete src/ "$HOST:$REMOTE_DIR/src/"
rsync "${RSYNC_OPTS[@]}" --delete build/ "$HOST:$REMOTE_DIR/build/"
rsync "${RSYNC_OPTS[@]}" --delete tests/ "$HOST:$REMOTE_DIR/tests/"
rsync "${RSYNC_OPTS[@]}" --delete scripts/ "$HOST:$REMOTE_DIR/scripts/"

# Sync root runtime/config files (preserving *.config.json, overlay.state.json, node_modules, static/previews)
rsync "${RSYNC_OPTS[@]}" \
	.gitignore \
	server.js \
	package.json \
	package-lock.json \
	svelte.config.js \
	tsconfig.json \
	vite.config.ts \
	"$HOST:$REMOTE_DIR/"

NEW_LOCK_HASH="$(sha256sum package-lock.json | awk '{print $1}')"

ssh "$HOST" bash -s -- "$REMOTE_DIR" "$SERVICE" "$PREV_LOCK_HASH" "$NEW_LOCK_HASH" <<'EOF'
set -euo pipefail
REMOTE_DIR="$1"
SERVICE="$2"
PREV_HASH="$3"
NEW_HASH="$4"

if [[ "$PREV_HASH" != "$NEW_HASH" ]]; then
	echo "[deploy] package-lock.json changed; running npm ci --omit=dev..."
	su -s /bin/bash bssc -c "cd '$REMOTE_DIR' && npm ci --omit=dev"
fi

systemctl restart "$SERVICE"
sleep 1
STATUS="$(systemctl is-active "$SERVICE")"
echo "[deploy] service=$SERVICE status=$STATUS"
[[ "$STATUS" == "active" ]]

OV_CODE="$(curl -sS -o /dev/null -w '%{http_code}' http://127.0.0.1:3001/overlay)"
PV_CODE="$(curl -sS -o /dev/null -w '%{http_code}' http://127.0.0.1:3001/api/previews)"
echo "[deploy] GET /overlay=$OV_CODE GET /api/previews=$PV_CODE"
[[ "$OV_CODE" == "200" && "$PV_CODE" == "200" ]]
EOF
