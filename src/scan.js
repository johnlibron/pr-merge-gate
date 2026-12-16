import { detectAi } from "./ai-detect.js";
import { computeSignals, SIGNAL_INFO } from "./signals.js";
import { heuristicScore, RULES_FOR_PAGE } from "./heuristic.js";
import { reviewState } from "./gate.js";
import { QUESTIONS, cleanBody } from "./questions.js";
import { pool } from "./github.js";

export async function scorePullRequests(raw, config, { llmScorer = null, reuseLlm = () => null, log = () => {} } = {}) {
  const todo = raw.filter(pr => !config.aiOnly || detectAi(pr, config.detect).isAi);
  const prs = await pool(todo, llmScorer ? config.llm.concurrency || 3 : 1, async pr => {
    const ai = detectAi(pr, config.detect);
    const sig = computeSignals(pr);
    const heuristic = heuristicScore(pr, sig);
    let llm = null, llmError = null;
    const kept = llmScorer && reuseLlm(pr);
    if (kept) llm = kept;
    else if (llmScorer) {
      const started = Date.now();
      try {
        llm = await llmScorer(pr, sig);
        llm.ms = Date.now() - started;
      } catch (e) {
        llmError = e.message;
        log(`  ${pr.key}: LLM scoring failed, using heuristic (${e.message})`);
      }
    }
    const row = {
      key: pr.key || `${pr.repo.split("/")[1]}#${pr.number}`,
      repo: pr.repo,
      number: pr.number,
      url: pr.url,
      title: pr.title,
      author: pr.author,
      draft: pr.draft,
      labels: pr.labels || [],
      head_ref: pr.head_ref,
      base_ref: pr.base_ref,
      mergeable_state: pr.mergeable_state,
      additions: pr.additions,
      deletions: pr.deletions,
      changed_files: pr.changed_files,
      updated_at: pr.updated_at,
      files: (pr.files || []).map(f => f.filename),
      ci: pr.ci,
      review: reviewState(pr.reviews),
      ai,
      signals: sig.signals,
      signal_evidence: sig.evidence,
      heuristic,
      llm,
      llm_error: llmError,
      scores: llm || heuristic,
      body: cleanBody(pr.body),
    };
    log(`  scored ${row.key}`);
    return row;
  });
  return prs;
}

export function buildReport(prs, config, meta = {}) {
  return {
    generated_at: new Date().toISOString(),
    source: meta.source || "github",
    scorer: config.llm.enabled ? `${config.llm.engine === "api" ? "Claude API" : "Claude Code"} ${config.llm.model} (effort ${config.llm.effort}, ${config.llm.runs} run${config.llm.runs > 1 ? "s" : ""}) + heuristic fallback` : "heuristic",
    ai_only: config.aiOnly,
    scanned: meta.scanned ?? prs.length,
    thresholds: config.thresholds,
    questions: QUESTIONS,
    rules: RULES_FOR_PAGE,
    signal_info: SIGNAL_INFO,
    prs,
  };
}
