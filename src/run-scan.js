import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { resolveToken, createClient } from "./github.js";
import { collectPullRequests } from "./collect.js";
import { scorePullRequests, buildReport } from "./scan.js";
import { createClaudeScorer, createClaudeCodeScorer } from "./claude-scorer.js";
import { createClaudeTracker, trackPullRequests, MERGE } from "./tracker.js";

const readJson = (file, fallback) => { try { return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : fallback; } catch { return fallback; } };

export const claudeTracker = (config, fixtures = null) => config.tracker !== "rules" && !fixtures;

export const scorerId = llm => (llm.enabled ? `${llm.engine}:${llm.model}:${llm.effort}:${llm.runs}` : "heuristic");

export async function runScan(config, { out, fixtures = null, label = null, progress = () => {}, log = () => {} }) {
  let raw, source, listed, reused = 0;
  const cacheFile = join(dirname(out), "pr-cache.json");
  const cache = readJson(cacheFile, { prs: {} });
  const previous = readJson(out, null);
  if (fixtures) {
    raw = JSON.parse(readFileSync(fixtures, "utf8"));
    listed = raw.length;
    source = `fixtures:${fixtures}`;
  } else {
    if (!config.repos.length && !config.search.length) throw new Error("No repos to scan. Add at least one owner/name.");
    const gh = createClient(resolveToken());
    ({ raw, listed, reused } = await collectPullRequests(gh, config, p => { progress(p); if (p.phase === "listing") log(p.text); }, cache));
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(cacheFile, JSON.stringify(cache));
    source = label || "github";
  }
  const llmScorer = !config.llm.enabled ? null : config.llm.engine === "api" ? await createClaudeScorer(config.llm) : createClaudeCodeScorer(config.llm);
  let n = 0;
  const id = scorerId(config.llm);
  const earlier = new Map(previous && previous.scorer_id === id ? previous.prs.filter(p => p.llm).map(p => [p.url, p]) : []);
  const prs = await scorePullRequests(raw, config, {
    llmScorer,
    reuseLlm: pr => { const e = earlier.get(pr.url); return e && e.updated_at === pr.updated_at ? e.llm : null; },
    log: m => { log(m); if (m.startsWith("  scored")) progress({ phase: "scoring", done: ++n, total: raw.length, text: `Scored ${n}/${raw.length}${llmScorer ? " with Claude" : ""}` }); },
  });
  const earlierTracker = new Map(previous ? previous.prs.filter(p => p.tracker && p.tracker.source === "claude").map(p => [p.url, p]) : []);
  const tracked = await trackPullRequests(prs, raw, {
    claude: claudeTracker(config, fixtures) ? createClaudeTracker({ ...config.llm, effort: "low" }) : null,
    reuse: row => { const e = earlierTracker.get(row.url); return e && e.updated_at === row.updated_at ? e.tracker : null; },
    concurrency: config.llm.concurrency || 3,
    log,
    progress,
  });
  const report = buildReport(prs, config, { source, scanned: listed });
  report.tracker_claude = tracked.claudeUsed;
  report.merge_info = MERGE;
  report.scorer_id = id;
  report.reused = reused;
  report.sources = { repos: config.repos, search: config.search, max_per_repo: config.maxPerRepo };
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, JSON.stringify(report, null, 2));
  return report;
}
