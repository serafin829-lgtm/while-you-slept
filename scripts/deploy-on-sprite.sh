#!/usr/bin/env bash
# Deploy While You Slept onto a Fly.io Sprite.
# Run this INSIDE the Sprite (fly sprites console / sprite console), from the cloned repo.
# Needs: a Sprite, and the GitHub connector (optionally Box and OpenRouter) granted to it.
set -euo pipefail

APP_DIR="${APP_DIR:-$HOME/while-you-slept}"
PORT="${PORT:-8080}"
cd "$APP_DIR"

echo "1) Node version (needs >= 22.5 for node:sqlite)"
node --version

echo "2) Connectors visible to this Sprite"
for p in github box openrouter; do
  printf '   %-10s ' "$p"
  sprite-env connectors find "$p" 2>&1 | tr '\n' ' ' | cut -c1-160 || true
  echo
done

echo "3) Persistent data directory on the Sprite disk"
mkdir -p /data 2>/dev/null || mkdir -p "$HOME/data"
DB=/data/while-you-slept.db
[ -d /data ] && [ -w /data ] || DB="$HOME/data/while-you-slept.db"

echo "4) Register the web service on port $PORT (supervised, restarts after sleep)"
PUB="${WYS_PUBLIC_DEMO-1}"
# Saved mode applies when restarting the default service, which cannot be deleted.
printf '%s\n' "$PUB" > "$APP_DIR/.wys-public-mode"
if sprite-env services get http >/dev/null 2>&1; then
  sprite-env services restart http
else
sprite-env services create http --cmd "$(command -v node)" --args "src/server.mjs" --dir "$APP_DIR" \
  --env "PORT=$PORT,WYS_MODE=live,WYS_DB_PATH=$DB,WYS_SWEEP_EVERY_HOURS=12,WYS_PUBLIC_DEMO=$PUB" --http-port "$PORT"
fi

sleep 2
echo "5) Local check"
curl -fsS "http://127.0.0.1:$PORT/api/health"; echo
curl -fsS "http://127.0.0.1:$PORT/api/connectors"; echo
curl -fsS "http://127.0.0.1:$PORT/api/prove"; echo
echo
echo "Now make the http service URL public from the dashboard or CLI, then open it and press 'Run the sweep now'."
