import { cleanBody } from "./questions.js";

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const round = v => Math.round(v * 1000) / 1000;

const DESTRUCTIVE_WORDS = /\b(backfill|repair|purge|wipe|bulk[- ]?(update|delete|change)|overwrite|re-?link|reassign|delete (the |all |existing )?(records|rows|data)|data fix|clean ?up (the )?(data|records))\b/i;
const HUMAN_WORDS = /\b(deploy (order|first|after|before|together)|pairs? with|depends on|do not merge|don't merge|wait(ing)? (for|on)|needs? (a |an )?(\w+ )?(decision|sign[- ]?off|confirmation|approval)|(product|finance|scope|business) (decision|call)|apply (it |this )?after|after .{0,40} approves?|run (it|this|the script|once)|APPLY=|dry[- ]run|manual(ly)? (step|run)|before (prod|production))\b/i;

export function heuristicScore(pr, sig) {
  const s = new Set(sig.signals);
  const body = cleanBody(pr.body);
  const d = { p: 0.08, why: [] }, h = { p: 0.12, why: [] }, r = { score: 0.25, why: [] };
  const add = (o, k, v, why) => { o[k] += v; o.why.push(why); };

  if (s.has("prod_write")) add(d, "p", 0.3, "added code writes records");
  if (s.has("one_off_task")) add(d, "p", 0.25, "one-off task or script");
  if (s.has("destructive_sql")) add(d, "p", 0.45, "drops or truncates schema objects");
  if (s.has("schema_migration")) add(d, "p", 0.12, "schema migration");
  if (DESTRUCTIVE_WORDS.test(body)) add(d, "p", 0.15, `body mentions "${body.match(DESTRUCTIVE_WORDS)[0]}"`);

  if (s.has("one_off_task")) add(h, "p", 0.3, "someone has to run the task");
  if (s.has("schema_migration")) add(h, "p", 0.15, "migration needs a deploy step");
  if (s.has("config_infra")) add(h, "p", 0.15, "config or infra change needs applying");
  if (s.has("deps")) add(h, "p", 0.05, "dependency change");
  if (HUMAN_WORDS.test(body)) add(h, "p", 0.4, `body mentions "${body.match(HUMAN_WORDS)[0]}"`);

  const weights = [
    ["possible_secret", 0.9, "possible secret in the diff"],
    ["money", 0.8, "touches money"],
    ["auth", 0.75, "touches auth"],
    ["destructive_sql", 0.5, "destructive schema change"],
    ["schema_migration", 0.3, "schema migration"],
    ["prod_write", 0.3, "writes records"],
    ["large_change", 0.5, "large diff"],
    ["build_or_ci", 0.2, "build or CI change"],
    ["deps", 0.15, "dependency change"],
    ["config_infra", 0.2, "config or infra change"],
    ["no_tests", 0.2, "no tests changed"],
    ["deletes_files", 0.1, "deletes files"],
  ];
  weights.forEach(([k, w, why]) => { if (s.has(k)) add(r, "score", w, why); });
  if (s.has("docs_only")) { r.score = 0.05; r.why = ["documentation only"]; d.p = 0.02; h.p = Math.min(h.p, 0.2); }

  const score = clamp(r.score, 0, 2);
  return {
    source: "heuristic",
    destructive: { p: round(clamp(d.p, 0, 0.98)), why: d.why.join("; ") || "no write or one-off signals" },
    needs_human: { p: round(clamp(h.p, 0, 0.98)), why: h.why.join("; ") || "nothing waits on a person" },
    risk: { score: round(score), level: score < 0.67 ? "low" : score < 1.34 ? "medium" : "high", why: r.why.join("; ") || "small, isolated change" },
  };
}
