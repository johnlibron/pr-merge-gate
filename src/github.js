import { execFileSync } from "node:child_process";

const API = "https://api.github.com";

export function resolveToken() {
  if (process.env.GITHUB_TOKEN) return process.env.GITHUB_TOKEN;
  if (process.env.GH_TOKEN) return process.env.GH_TOKEN;
  try {
    return execFileSync("gh", ["auth", "token"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    throw new Error("No GitHub token: set GITHUB_TOKEN or sign in with `gh auth login`.");
  }
}

export function createClient(token) {
  async function get(path) {
    const res = await fetch(path.startsWith("http") ? path : API + path, {
      method: "GET",
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${token}`,
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "pr-merge-gate",
      },
    });
    if (!res.ok) {
      const text = await res.text();
      throw new Error(`GitHub GET ${path} -> ${res.status}: ${text.slice(0, 200)}`);
    }
    return { data: await res.json(), link: res.headers.get("link") };
  }

  async function paginate(path) {
    const out = [];
    let next = path + (path.includes("?") ? "&" : "?") + "per_page=100";
    while (next) {
      const { data, link } = await get(next);
      out.push(...(Array.isArray(data) ? data : data.items || data.check_runs || []));
      const m = link && link.match(/<([^>]+)>;\s*rel="next"/);
      next = m ? m[1] : null;
    }
    return out;
  }

  return { get: async p => (await get(p)).data, paginate };
}

export function ciState(checkRuns, statuses) {
  const failing = [], pending = [];
  for (const c of checkRuns) {
    if (c.status !== "completed") pending.push(c.name);
    else if (["failure", "cancelled", "timed_out", "action_required", "startup_failure"].includes(c.conclusion)) failing.push(c.name);
  }
  const latest = new Map();
  for (const s of statuses) if (!latest.has(s.context)) latest.set(s.context, s);
  for (const s of latest.values()) {
    if (s.state === "pending") pending.push(s.context);
    else if (s.state === "failure" || s.state === "error") failing.push(s.context);
  }
  const total = checkRuns.length + latest.size;
  const state = failing.length ? "FAIL" : pending.length ? "PENDING" : total ? "PASS" : "NONE";
  return { state, failing, pending, total };
}

async function pool(items, size, fn) {
  const out = new Array(items.length);
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, async () => {
    while (i < items.length) { const k = i++; out[k] = await fn(items[k], k); }
  }));
  return out;
}

export async function fetchPullRequest(gh, repo, number) {
  const pr = await gh.get(`/repos/${repo}/pulls/${number}`);
  const [files, commits, reviews, checks, status] = await Promise.all([
    gh.paginate(`/repos/${repo}/pulls/${number}/files`),
    gh.paginate(`/repos/${repo}/pulls/${number}/commits`),
    gh.paginate(`/repos/${repo}/pulls/${number}/reviews`),
    gh.get(`/repos/${repo}/commits/${pr.head.sha}/check-runs?per_page=100`).then(d => d.check_runs || []),
    gh.get(`/repos/${repo}/commits/${pr.head.sha}/status`).then(d => d.statuses || []),
  ]);
  return {
    repo,
    number: pr.number,
    key: `${repo.split("/")[1]}#${pr.number}`,
    url: pr.html_url,
    title: pr.title,
    body: pr.body || "",
    author: pr.user.login,
    author_type: pr.user.type,
    draft: !!pr.draft,
    labels: pr.labels.map(l => l.name),
    head_ref: pr.head.ref,
    base_ref: pr.base.ref,
    head_sha: pr.head.sha,
    mergeable_state: pr.mergeable_state || "unknown",
    additions: pr.additions,
    deletions: pr.deletions,
    changed_files: pr.changed_files,
    created_at: pr.created_at,
    updated_at: pr.updated_at,
    files: files.map(f => ({ filename: f.filename, status: f.status, additions: f.additions, deletions: f.deletions, patch: f.patch || "" })),
    commits: commits.map(c => ({ sha: c.sha, message: c.commit.message, author: c.author ? c.author.login : c.commit.author.name })),
    reviews: reviews.map(r => ({ user: r.user ? r.user.login : "ghost", state: r.state, submitted_at: r.submitted_at })),
    ci: ciState(checks, status),
  };
}

export async function listOpenPullRequests(gh, { repos = [], search = [] }) {
  const refs = [];
  for (const repo of repos) {
    const list = await gh.paginate(`/repos/${repo}/pulls?state=open`);
    list.forEach(p => refs.push({ repo, number: p.number }));
  }
  for (const q of search) {
    const items = await gh.paginate(`/search/issues?q=${encodeURIComponent(q + " is:pr is:open")}`);
    items.forEach(it => {
      const repo = it.repository_url.replace(`${API}/repos/`, "");
      if (!refs.some(r => r.repo === repo && r.number === it.number)) refs.push({ repo, number: it.number });
    });
  }
  return refs;
}

export async function fetchAll(gh, refs, concurrency = 4, onProgress = () => {}) {
  let done = 0;
  return pool(refs, concurrency, async ref => {
    const pr = await fetchPullRequest(gh, ref.repo, ref.number);
    onProgress(++done, refs.length, pr.key);
    return pr;
  });
}
