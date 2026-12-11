export const LANES = [
  { id: "blocked", name: "Blocked", hint: "CI, review, draft, conflict or a secret" },
  { id: "destructive", name: "Destructive", hint: "writes production data: a person runs it, dry run first" },
  { id: "needs_human", name: "Needs human", hint: "a decision, deploy order or manual step" },
  { id: "senior", name: "Senior review", hint: "risk at or over the cut" },
  { id: "safe", name: "Safe to merge", hint: "under every cut; still needs one approval" },
];

export const DEFAULT_THRESHOLDS = { destructive: 0.5, needsHuman: 0.5, risk: 1.0, backstop: true, requireCi: true };

export function reviewState(reviews = []) {
  const latest = new Map();
  for (const r of reviews) {
    if (!["APPROVED", "CHANGES_REQUESTED", "DISMISSED"].includes(r.state)) continue;
    latest.set(r.user, r.state);
  }
  const states = [...latest.values()];
  const approvers = [...latest].filter(([, s]) => s === "APPROVED").map(([u]) => u);
  if (states.includes("CHANGES_REQUESTED")) return { state: "CHANGES_REQUESTED", approvers };
  if (approvers.length) return { state: "APPROVED", approvers };
  return { state: "REVIEW_REQUIRED", approvers };
}

export function decide(pr, t = DEFAULT_THRESHOLDS) {
  const reasons = [];
  const push = (lane, text) => reasons.push({ lane, text });
  const sig = new Set(pr.signals || []);
  const s = pr.scores;

  if (pr.ci.state === "FAIL") push("blocked", `CI failing: ${pr.ci.failing.join(", ") || "a check"}`);
  else if (pr.ci.state === "PENDING") push("blocked", `CI still running: ${pr.ci.pending.join(", ")}`);
  else if (pr.ci.state === "NONE" && t.requireCi) push("blocked", "no CI result on the head commit");
  if (pr.review.state === "CHANGES_REQUESTED") push("blocked", "changes requested and not re-approved");
  if (pr.draft) push("blocked", "still a draft");
  if (pr.mergeable_state === "dirty") push("blocked", "merge conflicts with the base branch");
  if (sig.has("possible_secret")) push("blocked", "added lines look like a secret: check before anything else");

  const backstop = t.backstop && ((sig.has("one_off_task") && sig.has("prod_write")) || sig.has("destructive_sql"));
  if (s.destructive.p >= t.destructive) push("destructive", `destructive P=${s.destructive.p.toFixed(2)} ≥ ${t.destructive.toFixed(2)}: ${s.destructive.why}`);
  else if (backstop) push("destructive", `code backstop: ${sig.has("destructive_sql") ? "destructive schema change" : "one-off task that writes records"} (P=${s.destructive.p.toFixed(2)})`);
  if (s.needs_human.p >= t.needsHuman) push("needs_human", `needs_human P=${s.needs_human.p.toFixed(2)} ≥ ${t.needsHuman.toFixed(2)}: ${s.needs_human.why}`);
  if (s.risk.score >= t.risk) push("senior", `risk ${s.risk.score.toFixed(2)} ≥ ${t.risk.toFixed(2)} on the 0–2 scale: ${s.risk.why}`);

  const lane = ["blocked", "destructive", "needs_human", "senior"].find(l => reasons.some(r => r.lane === l)) || "safe";
  const approved = pr.review.state === "APPROVED";
  if (lane === "safe") push("safe", approved ? "approved, CI green, under every cut" : "CI green and under every cut; still needs one approval");
  return { lane, reasons, approved, backstop };
}
