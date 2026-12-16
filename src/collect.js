import { listOpenPullRequests, fetchCommits, fetchPullRequest, pool } from "./github.js";
import { detectAi } from "./ai-detect.js";

export async function collectPullRequests(gh, config, progress = () => {}) {
  progress({ phase: "listing", text: "Listing open pull requests" });
  const refs = await listOpenPullRequests(gh, config);
  let checked = 0, fetched = 0;
  const kept = await pool(refs, config.concurrency || 4, async ref => {
    let commits = null;
    if (config.aiOnly && !detectAi(ref, config.detect).isAi) {
      commits = await fetchCommits(gh, ref.repo, ref.number);
      if (!detectAi({ ...ref, commits }, config.detect).isAi) {
        progress({ phase: "checking", done: ++checked, total: refs.length, text: `Checked ${checked}/${refs.length}` });
        return null;
      }
    }
    const pr = await fetchPullRequest(gh, ref.repo, ref.number, commits);
    fetched++;
    progress({ phase: "checking", done: ++checked, total: refs.length, text: `Checked ${checked}/${refs.length}, ${fetched} kept` });
    return pr;
  });
  return { raw: kept.filter(Boolean), listed: refs.length };
}
