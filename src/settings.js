import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";

const copilot = repo => `repo:${repo} author:app/copilot-swe-agent`;
const claude = repo => `repo:${repo} "Generated with Claude Code"`;

export const AUTO_MINUTES = [0, 15, 30, 60, 120, 240, 480];

export const SAMPLES = [
  { id: "vscode-all", repo: "microsoft/vscode", agent: "All authors", query: "repo:microsoft/vscode" },
  { id: "posthog-all", repo: "PostHog/posthog", agent: "All authors", query: "repo:PostHog/posthog" },
  { id: "dotnet-runtime-copilot", repo: "dotnet/runtime", agent: "Copilot coding agent", query: copilot("dotnet/runtime"), on: true },
  { id: "vscode-claude", repo: "microsoft/vscode", agent: "Claude Code", query: claude("microsoft/vscode"), on: true },
  { id: "vscode-copilot", repo: "microsoft/vscode", agent: "Copilot coding agent", query: copilot("microsoft/vscode") },
  { id: "aspnetcore-copilot", repo: "dotnet/aspnetcore", agent: "Copilot coding agent", query: copilot("dotnet/aspnetcore") },
  { id: "azure-python-copilot", repo: "Azure/azure-sdk-for-python", agent: "Copilot coding agent", query: copilot("Azure/azure-sdk-for-python") },
  { id: "posthog-claude", repo: "PostHog/posthog", agent: "Claude Code", query: claude("PostHog/posthog") },
  { id: "pydantic-ai-claude", repo: "pydantic/pydantic-ai", agent: "Claude Code", query: claude("pydantic/pydantic-ai") },
  { id: "sentry-claude", repo: "getsentry/sentry", agent: "Claude Code", query: claude("getsentry/sentry") },
  { id: "nextjs-claude", repo: "vercel/next.js", agent: "Claude Code", query: claude("vercel/next.js") },
  { id: "claude-code-claude", repo: "anthropics/claude-code", agent: "Claude Code", query: claude("anthropics/claude-code") },
];
const SAMPLE_IDS = new Set(SAMPLES.map(x => x.id));
const DEFAULT_SAMPLES = SAMPLES.filter(x => x.on).map(x => x.id);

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
    aiOnly: s.aiOnly === true,
    scorer: ["heuristic", "claude-code", "api"].includes(s.scorer) ? s.scorer : s.llm === true ? "api" : "heuristic",
    samples: Array.isArray(s.samples) && s.samples.some(id => SAMPLE_IDS.has(id)) ? s.samples.filter(id => SAMPLE_IDS.has(id)) : DEFAULT_SAMPLES,
    maxPerRepo: Math.max(1, Math.min(500, Math.round(Number(s.maxPerRepo) || 50))),
    tracker: s.tracker === "rules" ? "rules" : "claude",
    autoScanMinutes: AUTO_MINUTES.includes(Number(s.autoScanMinutes)) ? Number(s.autoScanMinutes) : 0,
  };
}

export function sourcesFor(settings) {
  if (settings.mode === "sample") return { repos: [], search: SAMPLES.filter(x => settings.samples.includes(x.id)).map(x => x.query) };
  return { repos: settings.repos, search: settings.search };
}

export function loadSettings(file, config) {
  const fallback = { mode: config.repos.length || config.search.length ? "mine" : "sample", repos: config.repos, search: config.search, aiOnly: config.aiOnly, scorer: config.llm.enabled ? config.llm.engine || "claude-code" : "heuristic", maxPerRepo: config.maxPerRepo, tracker: config.tracker };
  if (!existsSync(file)) return cleanSettings(fallback);
  try { return cleanSettings(JSON.parse(readFileSync(file, "utf8")), fallback); } catch { return cleanSettings(fallback); }
}

export function saveSettings(file, settings) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(settings, null, 2));
}
