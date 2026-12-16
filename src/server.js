import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { existsSync, readFileSync, writeFileSync, mkdirSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join, normalize, extname } from "node:path";
import { runScan } from "./run-scan.js";
import { SAMPLES, cleanSettings, loadSettings, saveSettings, sourcesFor } from "./settings.js";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".json": "application/json; charset=utf-8", ".svg": "image/svg+xml" };

const bad = msg => Object.assign(new Error(msg), { status: 400 });

async function readJson(req) {
  let body = "";
  for await (const chunk of req) { body += chunk; if (body.length > 64 * 1024) throw bad("request too large"); }
  return body ? JSON.parse(body) : {};
}

export function startServer({ port = 8787, host = "127.0.0.1", config, dataDir, scan = runScan, now = Date.now, tickMs = 60_000 }) {
  const dataFile = join(dataDir, "gate.json");
  const settingsFile = join(dataDir, "settings.json");
  const labelsFile = join(dataDir, "labels.json");
  let settings = loadSettings(settingsFile, config);
  let labels = {};
  try { if (existsSync(labelsFile)) labels = JSON.parse(readFileSync(labelsFile, "utf8")); } catch { labels = {}; }

  function setLabel(input) {
    const url = String(input.url || "");
    if (!/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+$/.test(url)) throw bad("Not a GitHub pull request URL");
    const next = { ...(labels[url] || {}) };
    if ("risk" in input) {
      if (!["low", "medium", "high", null, ""].includes(input.risk)) throw bad("Risk must be low, medium or high");
      next.risk = input.risk || undefined;
    }
    if ("hold" in input) next.hold = input.hold === true ? true : input.hold === false ? false : undefined;
    if (next.risk === undefined && next.hold === undefined) delete labels[url];
    else labels[url] = { risk: next.risk, hold: next.hold, at: new Date().toISOString() };
    mkdirSync(dataDir, { recursive: true });
    writeFileSync(labelsFile, JSON.stringify(labels, null, 2));
    return labels[url] || null;
  }
  let status = { running: false, phase: "idle", text: "", error: null, started_at: null, finished_at: null };
  let lastScanAt = existsSync(dataFile) ? statSync(dataFile).mtimeMs : 0;
  const hasSources = () => { const src = sourcesFor(settings); return src.repos.length > 0 || src.search.length > 0; };
  const nextAutoAt = () => (settings.autoScanMinutes && hasSources() ? lastScanAt + settings.autoScanMinutes * 60_000 : null);
  const publicStatus = () => { const n = nextAutoAt(); return { ...status, next_scan_at: n && !status.running ? new Date(Math.max(n, now())).toISOString() : null }; };

  function startScan(auto = false) {
    lastScanAt = now();
    const src = sourcesFor(settings);
    const cfg = {
      ...config,
      repos: src.repos,
      search: src.search,
      aiOnly: settings.aiOnly,
      maxPerRepo: settings.maxPerRepo,
      llm: { ...config.llm, enabled: settings.scorer !== "heuristic", engine: settings.scorer },
    };
    status = { running: true, auto, phase: "starting", text: auto ? "Starting the automatic scan" : "Starting scan", error: null, started_at: new Date(lastScanAt).toISOString(), finished_at: null };
    scan(cfg, {
      out: dataFile,
      label: settings.mode === "sample" ? "public sample" : "your repos",
      progress: p => { status = { ...status, ...p }; },
    }).then(
      () => { status = { ...status, running: false, phase: "done", text: "Scan finished", finished_at: new Date().toISOString() }; },
      e => { status = { ...status, running: false, phase: "error", error: e.message, finished_at: new Date().toISOString() }; },
    );
  }

  const server = createServer(async (req, res) => {
    const url = new URL(req.url, `http://${req.headers.host}`);
    const send = (code, body, type = "application/json; charset=utf-8") => { res.writeHead(code, { "Content-Type": type, "Cache-Control": "no-store" }); res.end(body); };
    const json = (code, obj) => send(code, JSON.stringify(obj));
    if (!/^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(req.headers.host || "")) return json(421, { error: "local requests only" });
    try {
      if (req.method === "POST") {
        if (!req.headers.origin || new URL(req.headers.origin).host !== req.headers.host) return json(403, { error: "cross-origin request refused" });
        if (!(req.headers["content-type"] || "").startsWith("application/json")) return json(415, { error: "send JSON" });
        if (url.pathname === "/api/settings" || url.pathname === "/api/scan") {
          const input = await readJson(req);
          if (Object.keys(input).length) { settings = cleanSettings(input, settings); saveSettings(settingsFile, settings); }
          if (url.pathname === "/api/scan") {
            if (status.running) return json(409, { error: "A scan is already running." });
            if (!hasSources()) return json(400, { error: "Add at least one repo (owner/name) before scanning." });
            startScan();
            return json(202, { settings, status: publicStatus() });
          }
          return json(200, { settings });
        }
        if (url.pathname === "/api/labels") return json(200, { label: setLabel(await readJson(req)) });
        return json(404, { error: "not found" });
      }
      if (req.method !== "GET") return json(405, { error: "method not allowed" });
      if (url.pathname === "/api/gate") {
        if (!existsSync(dataFile)) return json(404, { error: "No scan yet." });
        return send(200, await readFile(dataFile, "utf8"));
      }
      if (url.pathname === "/api/settings") return json(200, { settings, samples: SAMPLES });
      if (url.pathname === "/api/status") return json(200, publicStatus());
      if (url.pathname === "/api/labels") return json(200, labels);
      if (url.pathname === "/lib/gate.js") return send(200, await readFile(join(ROOT, "src/gate.js")), TYPES[".js"]);
      const rel = url.pathname === "/" ? "index.html" : url.pathname.slice(1);
      const file = normalize(join(ROOT, "public", rel));
      if (!file.startsWith(join(ROOT, "public")) || !existsSync(file)) return send(404, "not found", "text/plain");
      return send(200, await readFile(file), TYPES[extname(file)] || "application/octet-stream");
    } catch (e) {
      return json(e.status || (e instanceof SyntaxError || /^Not a repo/.test(e.message) ? 400 : 500), { error: e.message });
    }
  });
  const timer = setInterval(() => {
    const due = nextAutoAt();
    if (due !== null && !status.running && now() >= due) startScan(true);
  }, tickMs);
  timer.unref();
  server.on("close", () => clearInterval(timer));
  return new Promise(resolve => server.listen(port, host, () => resolve(server)));
}
