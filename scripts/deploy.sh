#!/usr/bin/env bash
set -euo pipefail

HOST="${DEPLOY_HOST:-patsan-vps}"
REMOTE_DIR="${DEPLOY_DIR:-/opt/bssc-overlay}"
SERVICE="${DEPLOY_SERVICE:-bssc-overlay}"
OWNER="${DEPLOY_OWNER:-bssc:bssc}"
HEALTH_PORT="${HEALTH_PORT:-3001}"
RUN_USER="${OWNER%%:*}"

# Validate deployment parameters to prevent unsafe remote paths or shell injection
if [[ -z "$REMOTE_DIR" || "$REMOTE_DIR" == "/" || "$REMOTE_DIR" != /* || "$REMOTE_DIR" == *".."* || ! "$REMOTE_DIR" =~ ^/[A-Za-z0-9._/-]+$ ]]; then
	echo "[deploy] Invalid DEPLOY_DIR: $REMOTE_DIR" >&2
	exit 1
fi
if [[ ! "$SERVICE" =~ ^[A-Za-z0-9@._-]+$ ]]; then
	echo "[deploy] Invalid DEPLOY_SERVICE: $SERVICE" >&2
	exit 1
fi
if [[ ! "$RUN_USER" =~ ^[a-z_][a-z0-9_-]*$ ]]; then
	echo "[deploy] Invalid DEPLOY_OWNER user: $RUN_USER" >&2
	exit 1
fi
if [[ ! "$HEALTH_PORT" =~ ^[0-9]+$ ]] || (( HEALTH_PORT < 1 || HEALTH_PORT > 65535 )); then
	echo "[deploy] Invalid HEALTH_PORT: $HEALTH_PORT" >&2
	exit 1
fi

if [[ "${SKIP_CHECKS:-0}" != "1" ]]; then
	npm run check
	npm test
fi

npm run build

# Record remote lockfile hash before syncing so we only run `npm ci` when deps change
PREV_LOCK_HASH="$(
	ssh -- "$HOST" bash -s -- "$REMOTE_DIR" <<'EOF' || true
set -euo pipefail
LOCK_FILE="$1/package-lock.json"
if [[ -f "$LOCK_FILE" ]]; then
	sha256sum -- "$LOCK_FILE" | awk '{print $1}'
fi
EOF
)"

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

ssh -- "$HOST" bash -s -- "$REMOTE_DIR" "$SERVICE" "$RUN_USER" "$HEALTH_PORT" "$PREV_LOCK_HASH" "$NEW_LOCK_HASH" <<'EOF'
set -euo pipefail
REMOTE_DIR="$1"
SERVICE="$2"
RUN_USER="$3"
HEALTH_PORT="$4"
PREV_HASH="$5"
NEW_HASH="$6"

# Enforce restrictive permissions on secret configs and persisted state
shopt -s nullglob
for secret_file in "$REMOTE_DIR"/*.config.json "$REMOTE_DIR"/overlay.state.json; do
	chmod 600 -- "$secret_file"
done
shopt -u nullglob

if [[ "$PREV_HASH" != "$NEW_HASH" ]]; then
	echo "[deploy] package-lock.json changed; running npm ci --omit=dev as $RUN_USER..."
	printf -v ESC_DIR '%q' "$REMOTE_DIR"
	su -s /bin/bash "$RUN_USER" -c "cd -- $ESC_DIR && npm ci --omit=dev"
fi

systemctl restart -- "$SERVICE"
sleep 1
STATUS="$(systemctl is-active -- "$SERVICE")"
echo "[deploy] service=$SERVICE status=$STATUS"
[[ "$STATUS" == "active" ]]

OV_CODE="$(curl -sS -o /dev/null -w '%{http_code}' "http://127.0.0.1:${HEALTH_PORT}/overlay")"
PV_CODE="$(curl -sS -o /dev/null -w '%{http_code}' "http://127.0.0.1:${HEALTH_PORT}/api/previews")"
echo "[deploy] GET /overlay=$OV_CODE GET /api/previews=$PV_CODE"
[[ "$OV_CODE" == "200" && "$PV_CODE" == "200" ]]
EOF
