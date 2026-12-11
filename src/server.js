import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join, normalize, extname } from "node:path";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".json": "application/json; charset=utf-8", ".svg": "image/svg+xml" };

export function startServer({ port = 8787, host = "127.0.0.1", dataFile, rescan }) {
  let scanning = null;
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, `http://${req.headers.host}`);
    const send = (code, body, type = "application/json; charset=utf-8") => { res.writeHead(code, { "Content-Type": type, "Cache-Control": "no-store" }); res.end(body); };
    if (!/^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(req.headers.host || "")) return send(421, JSON.stringify({ error: "local requests only" }));
    try {
      if (url.pathname === "/api/gate" && req.method === "GET") {
        if (!existsSync(dataFile)) return send(404, JSON.stringify({ error: `No scan yet. Run \`npm run scan\` or press Rescan. (${dataFile})` }));
        return send(200, JSON.stringify({ ...JSON.parse(await readFile(dataFile, "utf8")), can_rescan: !!rescan }));
      }
      if (url.pathname === "/api/scan" && req.method === "POST") {
        if (!rescan) return send(400, JSON.stringify({ error: "Rescan is off for this server." }));
        if (req.headers.origin && new URL(req.headers.origin).host !== req.headers.host) return send(403, JSON.stringify({ error: "cross-origin rescan refused" }));
        scanning ||= rescan().finally(() => { scanning = null; });
        await scanning;
        return send(200, JSON.stringify({ ok: true }));
      }
      if (req.method !== "GET") return send(405, JSON.stringify({ error: "read-only" }));
      if (url.pathname === "/lib/gate.js") return send(200, await readFile(join(ROOT, "src/gate.js")), TYPES[".js"]);
      const rel = url.pathname === "/" ? "index.html" : url.pathname.slice(1);
      const file = normalize(join(ROOT, "public", rel));
      if (!file.startsWith(join(ROOT, "public")) || !existsSync(file)) return send(404, "not found", "text/plain");
      return send(200, await readFile(file), TYPES[extname(file)] || "application/octet-stream");
    } catch (e) {
      return send(500, JSON.stringify({ error: e.message }));
    }
  });
  return new Promise(resolve => server.listen(port, host, () => resolve(server)));
}
