import { listOpenPullRequests, fetchCommits, fetchPullRequest, fetchCi, pool } from "./github.js";
import { detectAi } from "./ai-detect.js";

export const CACHE_MAX_AGE_MS = 6 * 3_600_000;

export async function collectPullRequests(gh, config, progress = () => {}, cache = { prs: {} }, now = Date.now) {
  progress({ phase: "listing", text: "Listing open pull requests" });
  const refs = await listOpenPullRequests(gh, config);
  const next = {};
  let checked = 0, fetched = 0, reused = 0;
  const tick = () => progress({ phase: "checking", done: ++checked, total: refs.length, text: `Checked ${checked}/${refs.length}${reused ? `, ${reused} unchanged` : ""}` });
  const kept = await pool(refs, config.concurrency || 8, async ref => {
    const id = `${ref.repo}#${ref.number}`;
    const hit = cache.prs[id];
    const fresh = hit && ref.updated_at && hit.updated_at === ref.updated_at && now() - hit.fetched_at < CACHE_MAX_AGE_MS;
    let commits = fresh ? hit.pr.commits : null;
    if (config.aiOnly && !detectAi(ref, config.detect).isAi) {
      commits ||= await fetchCommits(gh, ref.repo, ref.number);
      if (!detectAi({ ...ref, commits }, config.detect).isAi) {
        if (fresh) next[id] = hit;
        tick();
        return null;
      }
    }
    let pr;
    if (fresh) {
      pr = { ...hit.pr, ci: await fetchCi(gh, ref.repo, hit.pr.head_sha) };
      next[id] = hit;
      reused++;
    } else {
      pr = await fetchPullRequest(gh, ref.repo, ref.number, commits);
      next[id] = { updated_at: pr.updated_at, fetched_at: now(), pr };
      fetched++;
    }
    tick();
    return pr;
  });
  cache.prs = next;
  return { raw: kept.filter(Boolean), listed: refs.length, reused, fetched };
}
