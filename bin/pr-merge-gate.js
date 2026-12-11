#!/usr/bin/env node
import { parseArgs } from "node:util";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { loadConfig } from "../src/config.js";
import { resolveToken, createClient, listOpenPullRequests, fetchAll } from "../src/github.js";
import { scorePullRequests, buildReport } from "../src/scan.js";
import { createClaudeScorer } from "../src/claude-scorer.js";
import { decide, LANES } from "../src/gate.js";
import { startServer } from "../src/server.js";

const HELP = `pr-merge-gate: a local, read-only merge gate for AI-generated pull requests

Usage:
  pr-merge-gate scan  [--config gate.config.json] [--repo owner/name ...] [--search "org:acme"] [--all] [--llm] [--out data/gate.json] [--fixtures file.json]
  pr-merge-gate serve [--out data/gate.json] [--port 8787] [--config gate.config.json] [--llm]
  pr-merge-gate --help

scan    fetches open PRs from GitHub (GET requests only), keeps the AI-written ones and scores them.
        --all       score every open PR, not only AI-written ones
        --llm       also score with Claude (needs \`ant auth login\` or ANTHROPIC_API_KEY)
        --fixtures  score saved PR JSON instead of calling GitHub (used by \`npm run demo\`)
serve   opens the gate page on http://127.0.0.1:<port>. Its Rescan button reruns scan with the same options.

Nothing here merges, approves, comments or writes to GitHub.`;

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    config: { type: "string" },
    repo: { type: "string", multiple: true },
    search: { type: "string", multiple: true },
    all: { type: "boolean" },
    llm: { type: "boolean" },
    out: { type: "string", default: "data/gate.json" },
    fixtures: { type: "string" },
    port: { type: "string", default: "8787" },
    help: { type: "boolean", short: "h" },
  },
});

const cmd = positionals[0];
if (values.help || !cmd) { console.log(HELP); process.exit(values.help ? 0 : 1); }

function configFromArgs() {
  const config = loadConfig(values.config);
  if (values.repo) config.repos = values.repo;
  if (values.search) config.search = values.search;
  if (values.all) config.aiOnly = false;
  if (values.llm) config.llm.enabled = true;
  return config;
}

async function scan() {
  const config = configFromArgs();
  const log = m => console.error(m);
  let raw, source;
  if (values.fixtures) {
    raw = JSON.parse(readFileSync(values.fixtures, "utf8"));
    source = `fixtures:${values.fixtures}`;
  } else {
    if (!config.repos.length && !config.search.length) throw new Error("No repos to scan: pass --repo owner/name, --search, or list them in gate.config.json.");
    const gh = createClient(resolveToken());
    const refs = await listOpenPullRequests(gh, config);
    log(`Found ${refs.length} open PRs in ${config.repos.length} repos${config.search.length ? " + search" : ""}.`);
    raw = await fetchAll(gh, refs, config.concurrency, (n, total, key) => log(`  fetched ${n}/${total} ${key}`));
    source = "github";
  }
  const llmScorer = config.llm.enabled ? await createClaudeScorer(config.llm) : null;
  const prs = await scorePullRequests(raw, config, { llmScorer, log });
  const report = buildReport(prs, config, { source, scanned: raw.length });
  const out = resolve(values.out);
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, JSON.stringify(report, null, 2));

  const counts = Object.fromEntries(LANES.map(l => [l.id, 0]));
  prs.forEach(p => counts[decide(p, config.thresholds).lane]++);
  log(`\n${prs.length} of ${raw.length} PRs ${config.aiOnly ? "look AI-written" : "scored"} -> ${out}`);
  LANES.forEach(l => log(`  ${l.name.padEnd(14)} ${counts[l.id]}`));
  return report;
}

try {
  if (cmd === "scan") await scan();
  else if (cmd === "serve") {
    const port = Number(values.port);
    await startServer({ port, dataFile: resolve(values.out), rescan: values.fixtures ? null : scan });
    console.error(`Merge gate on http://127.0.0.1:${port} (read-only). Ctrl+C to stop.`);
  } else { console.error(HELP); process.exit(1); }
} catch (e) {
  console.error(`error: ${e.message}`);
  process.exit(1);
}
