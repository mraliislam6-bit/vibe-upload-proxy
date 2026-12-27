# ============================================================================
# VIBE 2GB TELEGRAM LOCAL BOT API + NGINX RANGE STREAMER + DIRECT UPLOAD SERVER
# Deploy this folder on Render (Docker Web Service) with Env Vars:
#   TELEGRAM_API_ID, TELEGRAM_API_HASH, TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID,
#   SUPABASE_URL, SUPABASE_ANON_KEY, WORKER_ORIGIN (https://vibe-media.vibe-app-str.workers.dev)
# ============================================================================
FROM aiogram/telegram-bot-api:latest

RUN apk add --no-cache nginx nodejs npm bash

WORKDIR /app
COPY nginx.conf /etc/nginx/nginx.conf
COPY upload_proxy.mjs /app/upload_proxy.mjs
COPY start.sh /app/start.sh
RUN sed -i 's/\r$//' /app/start.sh && chmod +x /app/start.sh && mkdir -p /var/lib/telegram-bot-api /tmp/vibe_uploads /run/nginx

EXPOSE 10000
ENTRYPOINT ["/app/start.sh"]
