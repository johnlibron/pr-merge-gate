import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { detectAi } from "../src/ai-detect.js";
import { computeSignals } from "../src/signals.js";
import { heuristicScore } from "../src/heuristic.js";
import { decide, reviewState, DEFAULT_THRESHOLDS } from "../src/gate.js";
import { ciState } from "../src/github.js";
import { scorePullRequests } from "../src/scan.js";
import { buildDiff } from "../src/claude-scorer.js";
import { loadConfig } from "../src/config.js";

const config = loadConfig();
const fixtures = JSON.parse(readFileSync(new URL("./fixtures/prs.json", import.meta.url)));
const byTitle = t => fixtures.find(p => p.title.startsWith(t));

test("detects AI authorship from author, body, commits, branch and label", () => {
  const src = t => detectAi(byTitle(t), config.detect).evidence.map(e => e.source);
  assert.deepEqual(src("Fix: Keep the cart"), ["author"]);
  assert.ok(src("Workaround: Re-link").includes("body"));
  assert.ok(src("Workaround: Re-link").includes("branch"));
  assert.deepEqual(src("Fix the radius search"), ["commits"]);
  assert.deepEqual(src("Refresh the session token"), ["label"]);
});

test("does not flag dependency bots or hand-written PRs as AI", () => {
  assert.equal(detectAi(byTitle("Upgrade rails"), config.detect).isAi, false);
  assert.equal(detectAi(byTitle("Tidy the header"), config.detect).isAi, false);
});

test("signals: one-off writer, destructive schema, secret, docs only", () => {
  const sig = t => computeSignals(byTitle(t)).signals;
  assert.ok(sig("Workaround: Re-link").includes("one_off_task"));
  assert.ok(sig("Workaround: Re-link").includes("prod_write"));
  assert.ok(sig("Remove the legacy").includes("destructive_sql"));
  assert.ok(sig("Add the analytics").includes("possible_secret"));
  assert.deepEqual(sig("Fix typos"), ["docs_only"]);
  assert.ok(!sig("Add route test").includes("no_tests"));
});

test("signal evidence never echoes the secret itself", () => {
  const { evidence } = computeSignals(byTitle("Add the analytics"));
  assert.ok(!JSON.stringify(evidence).includes("sk-live"));
});

test("review state takes each reviewer's latest verdict", () => {
  assert.equal(reviewState([{ user: "a", state: "CHANGES_REQUESTED" }, { user: "a", state: "APPROVED" }]).state, "APPROVED");
  assert.equal(reviewState([{ user: "a", state: "APPROVED" }, { user: "b", state: "CHANGES_REQUESTED" }]).state, "CHANGES_REQUESTED");
  assert.equal(reviewState([{ user: "a", state: "COMMENTED" }]).state, "REVIEW_REQUIRED");
});

test("CI state from check runs and statuses", () => {
  assert.equal(ciState([], []).state, "NONE");
  assert.equal(ciState([{ name: "t", status: "completed", conclusion: "success" }], []).state, "PASS");
  assert.equal(ciState([{ name: "t", status: "in_progress" }], []).state, "PENDING");
  assert.equal(ciState([{ name: "t", status: "completed", conclusion: "success" }], [{ context: "x", state: "failure" }]).state, "FAIL");
});

test("every fixture PR lands in the expected lane", async () => {
  const prs = await scorePullRequests(fixtures, config);
  const lane = t => decide(prs.find(p => p.title.startsWith(t)), DEFAULT_THRESHOLDS).lane;
  assert.equal(prs.length, 14, "every PR is scored by default, people's too");
  assert.equal(prs.filter(p => p.ai.evidence.length).length, 12);
  assert.equal((await scorePullRequests(fixtures, { ...config, aiOnly: true })).length, 12, "Only AI-written PRs skips the other two");
  assert.equal(lane("Fix: Keep the cart"), "safe");
  assert.equal(lane("Add route test"), "safe");
  assert.equal(lane("Fix typos"), "safe");
  assert.equal(lane("Workaround: Re-link"), "destructive");
  assert.equal(lane("Remove the legacy"), "destructive");
  assert.equal(lane("Charge the card fee"), "needs_human");
  assert.equal(lane("Refresh the session token"), "senior");
  assert.equal(lane("Show a readable error"), "blocked");
  assert.equal(lane("Bump the build image"), "blocked");
  assert.equal(lane("Fix the radius search"), "blocked");
  assert.equal(lane("Add the analytics"), "blocked");
  assert.equal(lane("Rewrite the checkout"), "blocked");
});

test("code backstop catches a one-off writer under the destructive cut", async () => {
  const [pr] = await scorePullRequests([byTitle("Workaround: Re-link")], config);
  const t = { ...DEFAULT_THRESHOLDS, destructive: 0.95 };
  assert.equal(decide(pr, t).lane, "destructive");
  assert.notEqual(decide(pr, { ...t, backstop: false }).lane, "destructive");
});

test("a failing LLM scorer falls back to the heuristic", async () => {
  const [pr] = await scorePullRequests([byTitle("Fix: Keep the cart")], config, { llmScorer: async () => { throw new Error("boom"); } });
  assert.equal(pr.scores.source, "heuristic");
  assert.equal(pr.llm_error, "boom");
});

test("LLM diff budget keeps every file name and flags truncation", () => {
  const pr = byTitle("Rewrite the checkout");
  const { diff, truncated } = buildDiff(pr, 60);
  assert.equal(truncated, true);
  pr.files.forEach(f => assert.ok(diff.includes(f.filename)));
  assert.equal(heuristicScore(pr, computeSignals(pr)).source, "heuristic");
});

test("Claude scorer averages rotated runs and sends the PR as data", async () => {
  const { createClaudeScorer } = await import("../src/claude-scorer.js");
  const sent = [];
  const answers = [
    { destructive: { p_yes: 0.2, why: "a" }, needs_human: { p_yes: 0.6, why: "b" }, risk: { p_low: 0, p_medium: 1, p_high: 0, why: "c" } },
    { destructive: { p_yes: 0.4, why: "a" }, needs_human: { p_yes: 0.8, why: "b" }, risk: { p_low: 0, p_medium: 0, p_high: 1, why: "c" } },
  ];
  const client = { beta: { messages: { create: async req => { sent.push(req); return { stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify(answers[sent.length - 1]) }] }; } } } };
  const score = await createClaudeScorer({ model: "claude-opus-5-5", effort: "low", runs: 2, maxDiffChars: 60000 }, client);
  const pr = byTitle("Charge the card fee");
  const out = await score(pr, computeSignals(pr));
  assert.equal(out.destructive.p, 0.3);
  assert.equal(out.needs_human.p, 0.7);
  assert.equal(out.risk.score, 1.5);
  assert.equal(out.risk.level, "high");
  assert.equal(sent[0].output_config.format.type, "json_schema");
  assert.ok(sent[0].messages[0].content.includes("invoice_builder.rb"));
  assert.notEqual(sent[0].messages[0].content, sent[1].messages[0].content);
});

test("Claude scorer surfaces a refusal as an error", async () => {
  const { createClaudeScorer } = await import("../src/claude-scorer.js");
  const client = { beta: { messages: { create: async () => ({ stop_reason: "refusal", stop_details: { category: "cyber" }, content: [] }) } } };
  const score = await createClaudeScorer({ model: "claude-opus-5-5", effort: "low", runs: 1, maxDiffChars: 1000 }, client);
  await assert.rejects(score(byTitle("Fix typos"), { signals: [] }), /declined \(cyber\)/);
});

test("built-in rules show how each score adds up", async () => {
  const [pr] = await scorePullRequests([byTitle("Workaround: Re-link")], config);
  const d = pr.heuristic.destructive;
  assert.equal(d.parts[0].why, "starting point");
  assert.ok(Math.abs(d.parts.reduce((a, p) => a + p.value, 0) - d.p) < 0.001 || d.p === 0.98);
  assert.ok(d.parts.some(p => p.signal === "prod_write"));
});

test("no write or destructive-schema signal from JS collection calls, helper names or docs", () => {
  const pr = { title: "t", body: "", additions: 3, deletions: 0, changed_files: 2, files: [
    { filename: "src/node/canvasService.ts", status: "modified", patch: "+this._sources.delete(source.id);\n+const t = truncateWithMarker(title); // truncate long titles\n+editor.save();" },
    { filename: "AGENTS.md", status: "modified", patch: "+Run DROP TABLE users only in a test database." },
  ] };
  const { signals } = computeSignals(pr);
  assert.ok(!signals.includes("prod_write"), signals.join());
  assert.ok(!signals.includes("destructive_sql"), signals.join());
  const ruby = computeSignals({ ...pr, files: [{ filename: "lib/tasks/fix.rake", status: "added", patch: "+job.save!\n+execute 'TRUNCATE TABLE audits'" }] });
  assert.ok(ruby.signals.includes("prod_write") && ruby.signals.includes("destructive_sql"), ruby.signals.join());
});

test("collection calls in Ruby and Python are not record writes", () => {
  const sig = (filename, patch) => computeSignals({ title: "t", body: "", additions: 1, deletions: 0, changed_files: 1, files: [{ filename, status: "modified", patch }] }).signals;
  assert.ok(!sig("scripts/merge.py", '+settings.update({"a": 1})\n+items.remove(x)').includes("prod_write"));
  assert.ok(!sig("lib/opts.rb", "+opts.delete(:force)").includes("prod_write"));
  assert.ok(sig("lib/fix.rb", "+user.update!(name: n)").includes("prod_write"));
  assert.ok(sig("app/fix.py", "+Job.objects.filter(a=1).update(b=2)").includes("prod_write"));
  assert.ok(sig("app/fix.py", "+job.delete()").includes("prod_write"));
});

test("a saved Claude score is reused instead of calling Claude again", async () => {
  let calls = 0;
  const saved = { destructive: { p: 0.1, why: "saved" }, needs_human: { p: 0.1, why: "saved" }, risk: { score: 0.2, level: "low", why: "saved" } };
  const [pr] = await scorePullRequests([fixtures[0]], config, { llmScorer: async () => { calls++; throw new Error("should not be called"); }, reuseLlm: () => saved });
  assert.equal(calls, 0);
  assert.equal(pr.scores.destructive.why, "saved");
});

test("tracker: Claude writes it, GitHub facts win on merge, rules take over when Claude is missing", async () => {
  const { ruleTracker, createClaudeTracker, trackPullRequests } = await import("../src/tracker.js");
  const rows = await scorePullRequests(fixtures, config);
  const raw = fixtures.map(f => ({ ...f, url: rows.find(r => r.number === f.number && r.repo === f.repo)?.url }));
  const rt = ruleTracker(rows[0]);
  assert.equal(rt.source, "rules");
  assert.ok(["low", "med", "high"].includes(rt.risk) && ["low", "med", "high"].includes(rt.impact));
  assert.ok(rt.desc.length > 0);

  let sent = null;
  const answer = { risk: "high", impact: "high", merge: "ready", desc: "Changes the invoice total.", note: "" };
  const claude = createClaudeTracker({ model: "m", effort: "low", maxDiffChars: 2000 }, async (args, input) => { sent = { args, input }; return JSON.stringify({ subtype: "success", structured_output: answer }); });
  const failing = rows.find(r => r.ci.state === "FAIL");
  const t = await claude(raw.find(p => p.url === failing.url), failing);
  assert.equal(t.source, "claude");
  assert.equal(t.merge, "fix", "a red CI overrides Claude's 'ready'");
  assert.ok(sent.args.includes("--tools") && sent.args[sent.args.indexOf("--tools") + 1] === "", "no tools");
  assert.match(sent.input, /<github ci="FAIL"/);
  answer.merge = "close";
  assert.equal((await claude(raw.find(p => p.url === failing.url), failing)).merge, "close", "but Claude's 'close' stands: no point fixing it");
  answer.merge = "ready";

  let calls = 0;
  const missing = async () => { calls++; throw new Error("claude CLI not found: install Claude Code"); };
  const copy = rows.map(r => ({ ...r }));
  const res = await trackPullRequests(copy, raw, { claude: missing });
  assert.ok(calls <= 3 && calls < copy.length, `stops calling Claude once it is missing (${calls} calls)`);
  assert.equal(res.claudeUsed, false);
  assert.ok(copy.every(r => r.tracker && r.tracker.source === "rules"));
  assert.ok(copy[0].tracker.fallback);

  const saved = { source: "claude", risk: "low", impact: "low", merge: "ready", desc: "saved", note: "" };
  const again = rows.map(r => ({ ...r }));
  await trackPullRequests(again, raw, { claude: async () => { throw new Error("should reuse"); }, reuse: () => saved });
  assert.ok(again.every(r => r.tracker.desc === "saved"));
  assert.equal(again.find(r => r.url === failing.url).tracker.merge, "fix", "reused entries still follow GitHub's current state");
});
