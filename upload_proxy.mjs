import http from "node:http";
import fs from "node:fs";
import path from "node:path";

const PORT = 8082;
const UPLOAD_DIR = "/tmp/vibe_uploads";
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

function cleanUrl(raw) {
  return String(raw || "").trim().replace(/\/rest\/v1\/?$/i, "").replace(/\/+$/, "");
}

function getEnvTrim(...keys) {
  for (const k of keys) {
    if (process.env[k] && String(process.env[k]).trim()) {
      return String(process.env[k]).trim();
    }
  }
  return "";
}

function getSupabaseConfig() {
  const supa = cleanUrl(
    getEnvTrim("SUPABASE_URL", "SUPABASE URL", "SUPA_URL") ||
      "https://kbzjfhxezqycljzvwnzx.supabase.co"
  );
  const key =
    getEnvTrim(
      "SUPABASE_ANON_KEY",
      "SUPABASE_API_KEY",
      "SUPABASE_PUBLISHABLE_KEY",
      "SUPABASE ANON_KEY"
    ) || "sb_publishable_J7OPSrMPG56uplcO5X28Mg_pAsRZry8";
  return { supa, key };
}

async function verifySupabaseUser(authHeader) {
  const auth = String(authHeader || "").trim();
  if (!auth.toLowerCase().startsWith("bearer ")) {
    return { ok: false, reason: "missing_bearer_header" };
  }
  const { supa, key } = getSupabaseConfig();
  if (!supa || !key) {
    return { ok: false, reason: "missing_supabase_env" };
  }
  try {
    const r = await fetch(`${supa}/auth/v1/user`, {
      headers: { Authorization: auth, apikey: key },
    });
    if (!r.ok) {
      return { ok: false, reason: `supabase_http_${r.status}` };
    }
    const user = await r.json();
    return { ok: Boolean(user && user.id), user, reason: "ok" };
  } catch (e) {
    return { ok: false, reason: `supabase_fetch_err` };
  }
}

// Uses native http.request with 30-minute timeout (avoids undici 5-min headersTimeout on 700MB-2GB uploads!)
function callLocalTelegram(token, method, payloadObj) {
  return new Promise((resolve, reject) => {
    const data = Buffer.from(JSON.stringify(payloadObj), "utf8");
    const req = http.request(
      {
        hostname: "127.0.0.1",
        port: 8081,
        path: `/bot${token}/${method}`,
        method: "POST",
        timeout: 30 * 60 * 1000,
        headers: {
          "Content-Type": "application/json",
          "Content-Length": data.length,
        },
      },
      (resp) => {
        let chunks = "";
        resp.setEncoding("utf8");
        resp.on("data", (c) => (chunks += c));
        resp.on("end", () => {
          try {
            resolve(JSON.parse(chunks));
          } catch {
            resolve({ ok: false, description: chunks.slice(0, 200) });
          }
        });
      }
    );
    req.on("timeout", () => req.destroy(new Error("telegram_local_timeout")));
    req.on("error", reject);
    req.write(data);
    req.end();
  });
}

const server = http.createServer(async (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type, X-File-Name, X-Media-Type");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  if (req.method === "OPTIONS") {
    res.writeHead(204);
    return res.end();
  }

  if (req.method === "GET" && req.url.startsWith("/vibe-upload")) {
    const { supa, key } = getSupabaseConfig();
    res.writeHead(200, { "Content-Type": "application/json" });
    return res.end(
      JSON.stringify({
        ok: true,
        service: "vibe-2gb-upload",
        authReady: Boolean(supa && key),
        telegramReady: Boolean(getEnvTrim("TELEGRAM_BOT_TOKEN") && getEnvTrim("TELEGRAM_CHAT_ID")),
      })
    );
  }

  if (req.method !== "POST" || !req.url.startsWith("/vibe-upload")) {
    res.writeHead(404, { "Content-Type": "application/json" });
    return res.end(JSON.stringify({ error: "not_found" }));
  }

  const check = await verifySupabaseUser(req.headers["authorization"]);
  if (!check.ok) {
    res.writeHead(401, { "Content-Type": "application/json" });
    return res.end(JSON.stringify({ error: "unauthorized", reason: check.reason }));
  }

  const rawName = String(req.headers["x-file-name"] || "video.mp4").replace(/[^a-zA-Z0-9._-]/g, "_");
  const mediaType = String(req.headers["x-media-type"] || "video").toLowerCase();
  const tmpFile = path.join(UPLOAD_DIR, `${Date.now()}_${rawName}`);

  try {
    // Stream raw body directly to local disk (uses < 1MB RAM even for a 2GB video!)
    await new Promise((resolve, reject) => {
      const ws = fs.createWriteStream(tmpFile);
      req.pipe(ws);
      ws.on("finish", resolve);
      ws.on("error", reject);
      req.on("error", reject);
    });

    const token = getEnvTrim("TELEGRAM_BOT_TOKEN");
    const chatId = getEnvTrim("TELEGRAM_CHAT_ID");
    const method = mediaType === "video" ? "sendVideo" : "sendDocument";
    const field = mediaType === "video" ? "video" : "document";

    // In --local mode, Telegram Bot API reads file:// directly from disk in 0 extra RAM!
    const body = {
      chat_id: chatId,
      [field]: `file://${tmpFile}`,
      ...(mediaType === "video" ? { supports_streaming: true } : {}),
    };

    let j = await callLocalTelegram(token, method, body);
    if (!j.ok && method === "sendVideo") {
      j = await callLocalTelegram(token, "sendDocument", {
        chat_id: chatId,
        document: `file://${tmpFile}`,
      });
    }

    const result = j && j.ok ? j.result : null;
    const sent = result && (result.video || result.document || result.animation || result.audio);
    if (!sent || !sent.file_id) {
      res.writeHead(502, { "Content-Type": "application/json" });
      return res.end(JSON.stringify({ error: "telegram_upload_failed", detail: j && j.description }));
    }

    const workerOrigin = cleanUrl(
      getEnvTrim("WORKER_ORIGIN") || "https://vibe-media.vibe-app-str.workers.dev"
    );
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(
      JSON.stringify({
        ok: true,
        file_id: sent.file_id,
        message_id: result.message_id,
        mediaType,
        mediaUrl: `${workerOrigin}/media/${encodeURIComponent(sent.file_id)}`,
      })
    );
  } catch (err) {
    res.writeHead(500, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "upload_error", detail: String(err) }));
  } finally {
    fs.unlink(tmpFile, () => {});
  }
});

server.requestTimeout = 30 * 60 * 1000;
server.headersTimeout = 60 * 1000;

server.listen(PORT, "127.0.0.1", () => {
  console.log(`VIBE 2GB Direct Upload Proxy listening on ${PORT}`);
});
