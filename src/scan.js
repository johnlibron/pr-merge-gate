import { detectAi } from "./ai-detect.js";
import { computeSignals } from "./signals.js";
import { heuristicScore } from "./heuristic.js";
import { reviewState } from "./gate.js";
import { QUESTIONS, cleanBody } from "./questions.js";

export async function scorePullRequests(raw, config, { llmScorer = null, log = () => {} } = {}) {
  const prs = [];
  for (const pr of raw) {
    const ai = detectAi(pr, config.detect);
    if (config.aiOnly && !ai.isAi) continue;
    const sig = computeSignals(pr);
    const heuristic = heuristicScore(pr, sig);
    let llm = null, llmError = null;
    if (llmScorer) {
      const started = Date.now();
      try {
        llm = await llmScorer(pr, sig);
        llm.ms = Date.now() - started;
      } catch (e) {
        llmError = e.message;
        log(`  ${pr.key}: LLM scoring failed, using heuristic (${e.message})`);
      }
    }
    prs.push({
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
    });
    log(`  scored ${prs[prs.length - 1].key}`);
  }
  return prs;
}

export function buildReport(prs, config, meta = {}) {
  return {
    generated_at: new Date().toISOString(),
    source: meta.source || "github",
    scorer: config.llm.enabled ? `claude:${config.llm.model} (effort ${config.llm.effort}, ${config.llm.runs} run${config.llm.runs > 1 ? "s" : ""}) + heuristic fallback` : "heuristic",
    ai_only: config.aiOnly,
    scanned: meta.scanned ?? prs.length,
    thresholds: config.thresholds,
    questions: QUESTIONS,
    prs,
  };
}
