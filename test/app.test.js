import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cleanSettings } from "../src/settings.js";
import { collectPullRequests } from "../src/collect.js";
import { startServer } from "../src/server.js";
import { loadConfig } from "../src/config.js";

const config = loadConfig();

test("settings accept owner/name or github links, dedupe, and reject junk", () => {
  const s = cleanSettings({ repos: "acme/api\nhttps://github.com/acme/web/\nacme/api", maxPerRepo: 9999 });
  assert.deepEqual(s.repos, ["acme/api", "acme/web"]);
  assert.equal(s.maxPerRepo, 500);
  assert.equal(s.mode, "mine");
  assert.throws(() => cleanSettings({ repos: "not a repo" }), /Not a repo/);
});

function fakeGitHub() {
  const calls = [], stamps = { 1: "t1", 2: "t1", 3: "t1" };
  const pr = (n, login, ref) => ({ number: n, user: { login }, body: "", labels: [], head: { ref }, updated_at: stamps[n] });
  const full = n => ({ number: n, html_url: `https://github.com/acme/api/pull/${n}`, title: `PR ${n}`, body: "", user: { login: n === 1 ? "Copilot" : "dev", type: "User" }, draft: false, labels: [], head: { ref: "x", sha: `sha${n}` }, base: { ref: "main" }, additions: 1, deletions: 0, changed_files: 1, updated_at: stamps[n] });
  const commit = msg => ({ sha: "c", commit: { message: msg, author: { name: "dev" } }, author: null });
  return {
    calls,
    stamps,
    get: async p => { calls.push(`GET ${p}`); if (/check-runs/.test(p)) return { check_runs: [] }; if (/\/status$/.test(p)) return { statuses: [] }; return full(Number(p.match(/pulls\/(\d+)/)[1])); },
    paginate: async (p, max) => {
      calls.push(`LIST ${p}`);
      if (/\/pulls\?state=open/.test(p)) return [pr(1, "Copilot", "copilot/fix"), pr(2, "dev", "feat"), pr(3, "dev", "fix")].slice(0, max);
      if (/pulls\/2\/commits/.test(p)) return [commit("Fix\n\nCo-Authored-By: Claude <noreply@anthropic.com>")];
      if (/pulls\/3\/commits/.test(p)) return [commit("Hand written")];
      return [];
    },
  };
}

test("collect keeps AI PRs, checks commits only when needed, and skips the rest cheaply", async () => {
  const gh = fakeGitHub();
  const { raw, listed } = await collectPullRequests(gh, { ...config, repos: ["acme/api"], search: [], aiOnly: true, maxPerRepo: 50 });
  assert.equal(listed, 3);
  assert.deepEqual(raw.map(p => p.number).sort(), [1, 2]);
  assert.equal(gh.calls.filter(c => /pulls\/2\/commits/.test(c)).length, 1, "commits fetched once and reused");
  assert.ok(!gh.calls.some(c => /pulls\/3(\/files|$)/.test(c)), "a human PR never gets a full fetch");
});

test("unchanged PRs reuse the last fetch and only refresh CI; changed or stale ones are fetched again", async () => {
  const gh = fakeGitHub();
  const cfg = { ...config, repos: ["acme/api"], search: [], aiOnly: false, maxPerRepo: 50 };
  let clock = 1_000_000_000;
  const cache = { prs: {} };
  const first = await collectPullRequests(gh, cfg, () => {}, cache, () => clock);
  assert.deepEqual([first.fetched, first.reused], [3, 0]);
  gh.calls.length = 0;
  gh.stamps[2] = "t2";
  const second = await collectPullRequests(gh, cfg, () => {}, cache, () => clock);
  assert.deepEqual([second.fetched, second.reused], [1, 2]);
  assert.equal(second.raw.length, 3);
  assert.ok(!gh.calls.some(c => /pulls\/(1|3)(\/files|\/commits|\/reviews|$)/.test(c)), "unchanged PRs skip the PR, files, commits and reviews");
  assert.equal(gh.calls.filter(c => /sha1\/(check-runs|status)/.test(c)).length, 2, "but their CI is always re-read");
  assert.ok(gh.calls.some(c => /pulls\/2\/files/.test(c)), "a PR that changed is fetched in full");
  clock += 7 * 3_600_000;
  const third = await collectPullRequests(gh, cfg, () => {}, cache, () => clock);
  assert.equal(third.fetched, 3, "entries older than 6 hours are refreshed, so conflict state can't go stale");
});

test("server: local-only, same-origin JSON posts, saves settings, runs one scan at a time", async () => {
  const dir = mkdtempSync(join(tmpdir(), "gate-"));
  let release, seen;
  const scan = (cfg, opts) => { seen = cfg; opts.progress({ phase: "checking", text: "Checked 1/2" }); return new Promise(r => { release = r; }); };
  const server = await startServer({ port: 0, config, dataDir: dir, scan });
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (path, body, headers = {}) => fetch(base + path, { method: "POST", headers: { "Content-Type": "application/json", Origin: base, ...headers }, body: JSON.stringify(body) });
  try {
    assert.equal((await post("/api/scan", {}, { Origin: "https://evil.example" })).status, 403);
    assert.equal((await fetch(base + "/api/scan", { method: "POST", headers: { Origin: base }, body: "{}" })).status, 415);
    assert.equal((await post("/api/scan", { mode: "mine", repos: "" })).status, 400);
    assert.equal((await post("/api/settings", { repos: "bad repo" })).status, 400);

    const r = await post("/api/scan", { mode: "mine", repos: "acme/api", maxPerRepo: 20, llm: false });
    assert.equal(r.status, 202);
    assert.deepEqual(seen.repos, ["acme/api"]);
    assert.equal(seen.maxPerRepo, 20);
    assert.equal((await post("/api/scan", {})).status, 409);
    assert.equal((await (await fetch(base + "/api/status")).json()).text, "Checked 1/2");
    release();
    await new Promise(r => setTimeout(r, 10));
    assert.equal((await (await fetch(base + "/api/status")).json()).phase, "done");
    assert.deepEqual(JSON.parse(readFileSync(join(dir, "settings.json"), "utf8")).repos, ["acme/api"]);

    await post("/api/settings", { mode: "sample" });
    await post("/api/scan", {});
    assert.ok(seen.search.some(q => q.includes("dotnet/runtime")));
    release();
    await new Promise(r => setTimeout(r, 10));
    await post("/api/scan", { samples: ["posthog-claude", "not-a-sample"] });
    assert.deepEqual(seen.search, ['repo:PostHog/posthog "Generated with Claude Code"']);
    release();
  } finally { server.close(); }
});

test("Claude Code scorer runs the CLI with no tools and reads structured output", async () => {
  const { createClaudeCodeScorer } = await import("../src/claude-scorer.js");
  let seenArgs, seenInput;
  const answer = { destructive: { p_yes: 0.1, why: "a" }, needs_human: { p_yes: 0.2, why: "b" }, risk: { p_low: 0, p_medium: 1, p_high: 0, why: "c" } };
  const run = async (args, input) => { seenArgs = args; seenInput = input; return JSON.stringify({ subtype: "success", is_error: false, structured_output: answer }); };
  const score = createClaudeCodeScorer({ ...config.llm, runs: 1 }, run);
  const pr = { repo: "acme/api", number: 1, author: "x", base_ref: "main", title: "T", body: "", files: [] };
  const out = await score(pr, { signals: [] });
  assert.equal(out.risk.score, 1);
  assert.equal(out.source, "claude-code:claude-opus-5-5");
  assert.deepEqual(seenArgs.slice(0, 4), ["-p", "--safe-mode", "--tools", ""]);
  assert.ok(seenArgs.includes("--json-schema"));
  assert.match(seenInput, /<pull_request repo="acme\/api"/);
  const bad = createClaudeCodeScorer(config.llm, async () => JSON.stringify({ subtype: "error_max_turns", is_error: true, result: "nope" }));
  await assert.rejects(bad(pr, { signals: [] }), /claude CLI/);
});

test("automatic scans run on the chosen interval and never overlap", async () => {
  const config = loadConfig(join(import.meta.dirname, "..", "gate.config.example.json"));
  const dir = mkdtempSync(join(tmpdir(), "gate-"));
  let clock = Date.now(), runs = 0, finish;
  const scan = () => { runs++; return new Promise(r => { finish = r; }); };
  const server = await startServer({ port: 0, config, dataDir: dir, scan, now: () => clock, tickMs: 5 });
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (path, body) => fetch(base + path, { method: "POST", headers: { "Content-Type": "application/json", Origin: base }, body: JSON.stringify(body) });
  const wait = ms => new Promise(r => setTimeout(r, ms));
  try {
    await post("/api/settings", { mode: "mine", repos: "acme/api", autoScanMinutes: 0 });
    await wait(30);
    assert.equal(runs, 0, "off means no automatic scan");
    assert.equal((await post("/api/settings", { autoScanMinutes: 7 })).status, 200);
    assert.equal((await (await fetch(base + "/api/settings")).json()).settings.autoScanMinutes, 0, "only the listed intervals are accepted");
    await post("/api/settings", { autoScanMinutes: 60 });
    await wait(30);
    assert.equal(runs, 1, "no earlier scan, so the first one starts at once");
    clock += 2 * 3_600_000;
    await wait(30);
    assert.equal(runs, 1, "a running scan is never started twice");
    finish(); await wait(30);
    assert.equal(runs, 2, "overdue, so the next scan starts as soon as the first ends");
    finish(); await wait(10);
    assert.equal(Date.parse((await (await fetch(base + "/api/status")).json()).next_scan_at), clock + 3_600_000);
    clock += 3_599_000; await wait(30);
    assert.equal(runs, 2, "not before the hour is up");
    clock += 1_000; await wait(30);
    assert.equal(runs, 3);
    finish();
  } finally { server.close(); }
});

test("tracker choice: Claude by default, never with --tracker rules, and bad values are refused", async () => {
  const { claudeTracker } = await import("../src/run-scan.js");
  const { loadConfig, EXAMPLE_CONFIG } = await import("../src/config.js");
  const { execFileSync } = await import("node:child_process");
  const base = loadConfig(EXAMPLE_CONFIG);
  assert.equal(base.tracker, "claude");
  assert.equal(claudeTracker(base), true);
  assert.equal(claudeTracker({ ...base, tracker: "rules" }), false);
  assert.equal(claudeTracker(base, "fixtures.json"), false);
  const bin = new URL("../bin/pr-merge-gate.js", import.meta.url).pathname;
  const fixtures = new URL("./fixtures/prs.json", import.meta.url).pathname;
  const out = join(mkdtempSync(join(tmpdir(), "pmg-")), "gate.json");
  assert.throws(() => execFileSync("node", [bin, "scan", "--fixtures", fixtures, "--tracker", "maybe", "--out", out], { stdio: "pipe" }), /--tracker must be claude or rules/);
  execFileSync("node", [bin, "scan", "--fixtures", fixtures, "--tracker", "rules", "--out", out], { stdio: "pipe" });
  const report = JSON.parse(readFileSync(out, "utf8"));
  assert.ok(report.prs.length && report.prs.every(p => p.tracker.source === "rules"));
});

test("the page starts from gate.config.json's tracker choice", async () => {
  const { loadSettings } = await import("../src/settings.js");
  const { EXAMPLE_CONFIG } = await import("../src/config.js");
  const missing = join(mkdtempSync(join(tmpdir(), "pmg-")), "settings.json");
  const config = loadConfig(EXAMPLE_CONFIG);
  assert.equal(loadSettings(missing, config).tracker, "claude");
  assert.equal(loadSettings(missing, { ...config, tracker: "rules" }).tracker, "rules");
});
