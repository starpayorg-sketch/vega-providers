"use strict";

const http = require("http");
const fs = require("fs");
const path = require("path");

const PORT = Number(process.env.PROVIDER_DEV_PORT || 3001);
const HOST = process.env.PROVIDER_DEV_HOST || "127.0.0.1";
const ROOT = __dirname;

const MIME_TYPES = {
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".ts": "text/plain; charset=utf-8",
};

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload, null, 2);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Access-Control-Allow-Origin": "*",
  });
  res.end(body);
}

function safeResolve(baseDir, reqPath) {
  const clean = decodeURIComponent(reqPath.split("?")[0]).replace(/^\/+/, "");
  const full = path.resolve(baseDir, clean);
  if (full !== baseDir && !full.startsWith(baseDir + path.sep)) return null;
  return full;
}

const server = http.createServer((req, res) => {
  if (req.method === "OPTIONS") {
    res.writeHead(204, {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
    });
    return res.end();
  }

  const pathname = (req.url || "/").split("?")[0];
  console.log(`[${new Date().toISOString()}] ${req.method} ${pathname}`);

  if (pathname === "/status") {
    const distDir = path.join(ROOT, "dist");
    const providers = fs.existsSync(distDir)
      ? fs
          .readdirSync(distDir, { withFileTypes: true })
          .filter((d) => d.isDirectory())
          .map((d) => d.name)
      : [];
    return sendJson(res, 200, {
      status: "ok",
      port: PORT,
      root: ROOT,
      providersCount: providers.length,
      providers,
    });
  }

  if (pathname === "/manifest.json" || pathname === "/urls.json") {
    const filePath = path.join(ROOT, pathname.slice(1));
    if (!fs.existsSync(filePath)) {
      return sendJson(res, 404, { error: `Missing ${pathname}` });
    }
    const raw = fs.readFileSync(filePath, "utf8");
    if (pathname === "/manifest.json") {
      try {
        const list = JSON.parse(raw);
        const mapped = list.map((item) => {
          if (item && item.type === "source") {
            return { ...item, name: "local-dev" };
          }
          if (item && typeof item.icon === "string" && item.icon.includes("/assets/")) {
            const assetName = item.icon.split("/assets/").pop();
            return { ...item, icon: `http://${HOST}:${PORT}/assets/${assetName}` };
          }
          return item;
        });
        return sendJson(res, 200, mapped);
      } catch (err) {
        return sendJson(res, 500, { error: err.message });
      }
    }
    res.writeHead(200, {
      "Content-Type": MIME_TYPES[".json"],
      "Cache-Control": "no-store",
      "Access-Control-Allow-Origin": "*",
    });
    return res.end(raw);
  }

  if (pathname.startsWith("/dist/") || pathname.startsWith("/assets/")) {
    const resolved = safeResolve(ROOT, pathname);
    if (!resolved || !fs.existsSync(resolved) || fs.statSync(resolved).isDirectory()) {
      return sendJson(res, 404, { error: `Not found: ${pathname}` });
    }
    const ext = path.extname(resolved).toLowerCase();
    res.writeHead(200, {
      "Content-Type": MIME_TYPES[ext] || "application/octet-stream",
      "Cache-Control": "no-store",
      "Access-Control-Allow-Origin": "*",
    });
    return fs.createReadStream(resolved).pipe(res);
  }

  return sendJson(res, 200, {
    name: "Sadify Local Provider Dev Server",
    endpoints: ["/status", "/manifest.json", "/urls.json", "/dist/<provider>/<module>.js"],
  });
});

server.listen(PORT, HOST, () => {
  console.log(`Sadify Provider Dev Server running at http://${HOST}:${PORT}`);
});
