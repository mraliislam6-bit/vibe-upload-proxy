#!/usr/bin/env bash
set -e

telegram-bot-api \
  --local \
  --http-port=8081 \
  --dir=/var/lib/telegram-bot-api \
  --temp-dir=/tmp/telegram-bot-api \
  --api-id="${TELEGRAM_API_ID}" \
  --api-hash="${TELEGRAM_API_HASH}" &

node /app/upload_proxy.mjs &

exec nginx -g "daemon off;"
