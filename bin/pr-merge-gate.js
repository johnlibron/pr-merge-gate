#!/usr/bin/env node
import { parseArgs } from "node:util";
import { resolve } from "node:path";
import { loadConfig } from "../src/config.js";
import { runScan } from "../src/run-scan.js";
import { decide, LANES } from "../src/gate.js";
import { startServer } from "../src/server.js";
import { SAMPLES } from "../src/settings.js";

const HELP = `pr-merge-gate: a local, read-only merge gate for AI-generated pull requests

Usage:
  pr-merge-gate serve [--port 8787] [--config gate.config.json]
  pr-merge-gate scan  [--repo owner/name ...] [--search "org:acme"] [--sample] [--max 50] [--ai-only] [--claude-code | --llm] [--tracker claude|rules] [--out data/gate.json]
  pr-merge-gate --help

serve   opens the gate on http://127.0.0.1:<port>. Pick repos and press Scan on the page.
scan    the same scan from the terminal, for scripts and cron.
        --repo      a repository to scan (repeatable)
        --search    also scan PRs a GitHub search finds (repeatable)
        --sample    scan the default public samples instead (pick others on the page)
        --max       open PRs to look at per repo or search, most recently updated first (default 50)
        --ai-only   score only PRs that look AI-written (default: every open PR)
        --claude-code  also score with Claude through your Claude Code sign-in (no API key; uses your plan's usage)
        --llm       also score with the Claude API instead (billed per call; needs \`ant auth login\` or ANTHROPIC_API_KEY)
        --tracker   who writes the Tracker: claude (default; uses your Claude plan, rules if Claude Code is missing) or rules (free)
        --fixtures  score saved PR JSON instead of calling GitHub (used by the tests)

Nothing here merges, approves, comments or writes to GitHub.`;

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    config: { type: "string" },
    repo: { type: "string", multiple: true },
    search: { type: "string", multiple: true },
    sample: { type: "boolean" },
    max: { type: "string" },
    all: { type: "boolean" },
    "ai-only": { type: "boolean" },
    llm: { type: "boolean" },
    "claude-code": { type: "boolean" },
    tracker: { type: "string" },
    out: { type: "string", default: "data/gate.json" },
    fixtures: { type: "string" },
    port: { type: "string", default: "8787" },
    help: { type: "boolean", short: "h" },
  },
});

const cmd = positionals[0];
if (values.help || !cmd) { console.log(HELP); process.exit(values.help ? 0 : 1); }

try {
  const config = loadConfig(values.config);
  if (cmd === "scan") {
    if (values.sample) { config.repos = []; config.search = SAMPLES.filter(x => x.on).map(x => x.query); }
    if (values.repo) config.repos = values.repo;
    if (values.search) config.search = values.search;
    if (values.max) config.maxPerRepo = Number(values.max);
    if (values.all) config.aiOnly = false;
    if (values["ai-only"]) config.aiOnly = true;
    if (values.tracker) {
      if (!["claude", "rules"].includes(values.tracker)) throw new Error("--tracker must be claude or rules");
      config.tracker = values.tracker;
    }
    if (values.llm) Object.assign(config.llm, { enabled: true, engine: "api" });
    if (values["claude-code"]) Object.assign(config.llm, { enabled: true, engine: "claude-code" });
    const out = resolve(values.out);
    let last = "";
    const report = await runScan(config, {
      out,
      fixtures: values.fixtures,
      label: values.sample ? "public sample" : null,
      log: m => console.error(m),
      progress: p => { if (p.phase === "checking" && p.text !== last && (p.done % 10 === 0 || p.done === p.total)) console.error(`  ${(last = p.text)}`); },
    });
    const counts = Object.fromEntries(LANES.map(l => [l.id, 0]));
    report.prs.forEach(p => counts[decide(p, config.thresholds).lane]++);
    console.error(`\n${report.prs.length} of ${report.scanned} PRs ${config.aiOnly ? "look AI-written" : `scored (${report.prs.filter(p => p.ai.evidence.length).length} by AI)`} -> ${out}`);
    LANES.forEach(l => console.error(`  ${l.name.padEnd(14)} ${counts[l.id]}`));
  } else if (cmd === "serve") {
    const port = Number(values.port);
    await startServer({ port, config, dataDir: resolve("data") });
    console.error(`Merge gate on http://127.0.0.1:${port} (read-only). Ctrl+C to stop.`);
  } else { console.error(HELP); process.exit(1); }
} catch (e) {
  console.error(`error: ${e.message}`);
  process.exit(1);
}
