import { cleanBody } from "./questions.js";

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const round = v => Math.round(v * 1000) / 1000;

const DESTRUCTIVE_WORDS = /\b(backfill|repair|purge|wipe|bulk[- ]?(update|delete|change)|overwrite|re-?link|reassign|delete (the |all |existing )?(records|rows|data)|data fix|clean ?up (the )?(data|records))\b/i;
const HUMAN_WORDS = /\b(deploy (order|first|after|before|together)|pairs? with|depends on|do not merge|don't merge|wait(ing)? (for|on)|needs? (a |an )?(\w+ )?(decision|sign[- ]?off|confirmation|approval)|(product|finance|scope|business) (decision|call)|apply (it |this )?after|after .{0,40} approves?|run (it|this|the script|once)|APPLY=|dry[- ]run|manual(ly)? (step|run)|before (prod|production))\b/i;

export const RULES = {
  destructive: {
    base: 0.08, max: 0.98, unit: "P(yes)",
    adds: [
      { signal: "prod_write", value: 0.3, why: "added code writes records" },
      { signal: "one_off_task", value: 0.25, why: "one-off task or script" },
      { signal: "destructive_sql", value: 0.45, why: "drops or truncates schema objects" },
      { signal: "schema_migration", value: 0.12, why: "schema migration" },
      { words: DESTRUCTIVE_WORDS, label: "description says backfill, repair, purge, overwrite…", value: 0.15, why: "description mentions" },
    ],
  },
  needs_human: {
    base: 0.12, max: 0.98, unit: "P(yes)",
    adds: [
      { signal: "one_off_task", value: 0.3, why: "someone has to run the task" },
      { signal: "schema_migration", value: 0.15, why: "migration needs a deploy step" },
      { signal: "config_infra", value: 0.15, why: "config or infra change needs applying" },
      { signal: "deps", value: 0.05, why: "dependency change" },
      { words: HUMAN_WORDS, label: "description says depends on, deploy order, dry run, needs a decision…", value: 0.4, why: "description mentions" },
    ],
  },
  risk: {
    base: 0.25, max: 2, unit: "score 0–2",
    adds: [
      { signal: "possible_secret", value: 0.9, why: "possible secret in the diff" },
      { signal: "money", value: 0.8, why: "touches money" },
      { signal: "auth", value: 0.75, why: "touches auth" },
      { signal: "destructive_sql", value: 0.5, why: "destructive schema change" },
      { signal: "large_change", value: 0.5, why: "large diff" },
      { signal: "schema_migration", value: 0.3, why: "schema migration" },
      { signal: "prod_write", value: 0.3, why: "writes records" },
      { signal: "build_or_ci", value: 0.2, why: "build or CI change" },
      { signal: "config_infra", value: 0.2, why: "config or infra change" },
      { signal: "no_tests", value: 0.2, why: "no tests changed" },
      { signal: "deps", value: 0.15, why: "dependency change" },
      { signal: "deletes_files", value: 0.1, why: "deletes files" },
    ],
  },
};

export const RULES_FOR_PAGE = Object.fromEntries(Object.entries(RULES).map(([k, r]) => [k, {
  base: r.base, max: r.max, unit: r.unit,
  adds: r.adds.map(a => ({ when: a.signal || a.label, value: a.value, kind: a.signal ? "signal" : "words" })),
}]));

function build(key, s, body) {
  const r = RULES[key];
  const parts = [{ why: "starting point", value: r.base }];
  for (const a of r.adds) {
    if (a.signal && s.has(a.signal)) parts.push({ why: a.why, value: a.value, signal: a.signal });
    else if (a.words && a.words.test(body)) parts.push({ why: `${a.why} "${body.match(a.words)[0]}"`, value: a.value });
  }
  return parts;
}

export function heuristicScore(pr, sig) {
  const s = new Set(sig.signals);
  const body = cleanBody(pr.body);
  let d = build("destructive", s, body), h = build("needs_human", s, body), r = build("risk", s, body);
  if (s.has("docs_only")) {
    d = [{ why: "documentation only", value: 0.02 }];
    h = h.reduce((a, p) => a + p.value, 0) > 0.2 ? [{ why: "documentation only (capped)", value: 0.2 }] : h;
    r = [{ why: "documentation only", value: 0.05 }];
  }
  const sum = parts => parts.reduce((a, p) => a + p.value, 0);
  const why = (parts, none) => parts.slice(1).map(p => p.why).join("; ") || (parts[0].why === "starting point" ? none : parts[0].why);
  const score = round(clamp(sum(r), 0, 2));
  return {
    source: "heuristic",
    destructive: { p: round(clamp(sum(d), 0, 0.98)), why: why(d, "no write or one-off signals"), parts: d },
    needs_human: { p: round(clamp(sum(h), 0, 0.98)), why: why(h, "nothing waits on a person"), parts: h },
    risk: { score, level: score < 0.67 ? "low" : score < 1.34 ? "medium" : "high", why: why(r, "small, isolated change"), parts: r },
  };
}
