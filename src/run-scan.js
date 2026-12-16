import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { resolveToken, createClient } from "./github.js";
import { collectPullRequests } from "./collect.js";
import { scorePullRequests, buildReport } from "./scan.js";
import { createClaudeScorer, createClaudeCodeScorer } from "./claude-scorer.js";

export async function runScan(config, { out, fixtures = null, label = null, progress = () => {}, log = () => {} }) {
  let raw, source, listed;
  if (fixtures) {
    raw = JSON.parse(readFileSync(fixtures, "utf8"));
    listed = raw.length;
    source = `fixtures:${fixtures}`;
  } else {
    if (!config.repos.length && !config.search.length) throw new Error("No repos to scan. Add at least one owner/name.");
    const gh = createClient(resolveToken());
    ({ raw, listed } = await collectPullRequests(gh, config, p => { progress(p); if (p.phase === "listing") log(p.text); }));
    source = label || "github";
  }
  const llmScorer = !config.llm.enabled ? null : config.llm.engine === "api" ? await createClaudeScorer(config.llm) : createClaudeCodeScorer(config.llm);
  let n = 0;
  const prs = await scorePullRequests(raw, config, {
    llmScorer,
    log: m => { log(m); if (m.startsWith("  scored")) progress({ phase: "scoring", done: ++n, total: raw.length, text: `Scored ${n}/${raw.length}${llmScorer ? " with Claude" : ""}` }); },
  });
  const report = buildReport(prs, config, { source, scanned: listed });
  report.sources = { repos: config.repos, search: config.search, max_per_repo: config.maxPerRepo };
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, JSON.stringify(report, null, 2));
  return report;
}
