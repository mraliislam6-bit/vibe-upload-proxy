import http from "node:http";
import fs from "node:fs";
import path from "node:path";

const PORT = 8082;
const TG_LOCAL = "http://127.0.0.1:8081";
const UPLOAD_DIR = "/tmp/vibe_uploads";
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

function cleanUrl(raw) {
  return String(raw || "").trim().replace(/\/rest\/v1\/?$/i, "").replace(/\/+$/, "");
}

async function verifySupabaseUser(authHeader) {
  if (!authHeader || !authHeader.startsWith("Bearer ")) return null;
  const supa = cleanUrl(process.env.SUPABASE_URL);
  const key = process.env.SUPABASE_ANON_KEY || "";
  if (!supa || !key) return null;
  const r = await fetch(`${supa}/auth/v1/user`, {
    headers: { Authorization: authHeader, apikey: key },
  });
  return r.ok ? await r.json() : null;
}

const server = http.createServer(async (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type, X-File-Name, X-Media-Type");
  res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
  if (req.method === "OPTIONS") {
    res.writeHead(204);
    return res.end();
  }
  if (req.method !== "POST" || !req.url.startsWith("/vibe-upload")) {
    res.writeHead(404, { "Content-Type": "application/json" });
    return res.end(JSON.stringify({ error: "not_found" }));
  }

  const user = await verifySupabaseUser(req.headers["authorization"]);
  if (!user) {
    res.writeHead(401, { "Content-Type": "application/json" });
    return res.end(JSON.stringify({ error: "unauthorized" }));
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

    const token = process.env.TELEGRAM_BOT_TOKEN;
    const chatId = process.env.TELEGRAM_CHAT_ID;
    const method = mediaType === "video" ? "sendVideo" : "sendDocument";
    const field = mediaType === "video" ? "video" : "document";

    // In --local mode, Telegram Bot API reads file:// directly from disk in 0 extra RAM!
    const body = {
      chat_id: chatId,
      [field]: `file://${tmpFile}`,
      ...(mediaType === "video" ? { supports_streaming: true } : {}),
    };

    const tgResp = await fetch(`${TG_LOCAL}/bot${token}/${method}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const j = await tgResp.json();
    const result = j && j.ok ? j.result : null;
    const sent = result && (result.video || result.document || result.animation || result.audio);
    if (!sent || !sent.file_id) {
      res.writeHead(502, { "Content-Type": "application/json" });
      return res.end(JSON.stringify({ error: "telegram_upload_failed", detail: j && j.description }));
    }

    const workerOrigin = cleanUrl(process.env.WORKER_ORIGIN || "https://vibe-media.vibe-app-str.workers.dev");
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

server.listen(PORT, "127.0.0.1", () => {
  console.log(`VIBE 2GB Direct Upload Proxy listening on ${PORT}`);
});
