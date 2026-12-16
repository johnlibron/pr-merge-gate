import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";

export const SAMPLE = {
  repos: [],
  search: [
    "repo:dotnet/runtime author:app/copilot-swe-agent",
    "repo:microsoft/vscode \"Generated with Claude Code\"",
  ],
  note: "Public sample: Copilot coding-agent PRs in dotnet/runtime and Claude Code PRs in microsoft/vscode.",
};

const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

export function cleanSettings(input, fallback = {}) {
  const s = { ...fallback, ...(input || {}) };
  const list = v => (Array.isArray(v) ? v : String(v || "").split(/\r?\n|,/)).map(x => String(x).trim()).filter(Boolean);
  const repos = [...new Set(list(s.repos).map(r => r.replace(/^https:\/\/github\.com\//, "").replace(/\/+$/, "")))];
  const bad = repos.filter(r => !REPO.test(r));
  if (bad.length) throw new Error(`Not a repo (use owner/name): ${bad.join(", ")}`);
  const search = [...new Set(list(s.search).map(q => q.slice(0, 256)))];
  return {
    mode: s.mode === "sample" ? "sample" : "mine",
    repos,
    search,
    aiOnly: s.aiOnly !== false,
    scorer: ["heuristic", "claude-code", "api"].includes(s.scorer) ? s.scorer : s.llm === true ? "api" : "heuristic",
    maxPerRepo: Math.max(1, Math.min(500, Math.round(Number(s.maxPerRepo) || 50))),
  };
}

export function sourcesFor(settings) {
  return settings.mode === "sample" ? { repos: SAMPLE.repos, search: SAMPLE.search } : { repos: settings.repos, search: settings.search };
}

export function loadSettings(file, config) {
  const fallback = { mode: config.repos.length || config.search.length ? "mine" : "sample", repos: config.repos, search: config.search, aiOnly: config.aiOnly, scorer: config.llm.enabled ? config.llm.engine || "claude-code" : "heuristic", maxPerRepo: config.maxPerRepo };
  if (!existsSync(file)) return cleanSettings(fallback);
  try { return cleanSettings(JSON.parse(readFileSync(file, "utf8")), fallback); } catch { return cleanSettings(fallback); }
}

export function saveSettings(file, settings) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(settings, null, 2));
}
